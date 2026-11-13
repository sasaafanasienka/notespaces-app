---
title: 'E3H-S3: предел документа на экране и потолок кадра в send'
type: 'bugfix'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 1ef6332f9291f9402f362ca78a96c31ab44f0eed
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening/stories/E3H-S3-document-limit-and-frame-ceiling.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening-context.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-3-hardening/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `receiveRemoteUpdate` уже возвращает `{ applied: false, rejected: true, reason: 'DOCUMENT_TOO_LARGE', limitBytes }`, но `noteSession.onUpdate` результат игнорирует: пользователь остаётся на тексте и не узнаёт, что чужая правка не принята. `openRealtimeSocket().send` длину не смотрит, поэтому сырой кадр в 1 048 577 байт ушёл бы на провод, сервер закрыл бы сокет `1009`, а клиент на `1009` не переподключается (AD-33).

**Approach:** `noteSession` читает исход `receiveUpdate` и держит эфемерную причину в снимке экрана; успешное применение её снимает, повторный такой же отказ оставляет. `resolveNoteView` при виде `content` отдаёт текст причины, страница показывает её полоской внутри `note-view-content` с `testID="note-view-document-too-large"`, без кнопки и без перехода в `unavailable`/`error`. `send` отвергает длину больше `PROTOCOL_LIMITS.maxInboundFrameBytes` до `socket.send`.

## Boundaries & Constraints

**Always:** AD-5, AD-33, AD-34, AD-38, AD-39, AD-41. Лимит — `PROTOCOL_LIMITS`: второй константы и литерала `524288` нет в `pages`, `entities`, `shared/lib/realtime`. Число на экране — то же значение, что `receiveRemoteUpdate` положил в `limitBytes` из `PROTOCOL_LIMITS.maxEncodedDocumentBytes`. Вид остаётся `content`, заголовок и тело не заменяются. Причина — эфемерное состояние React/снимка, не строка SQLite. `markContentUnavailable` для этого отказа не зовётся. Отказ `send` — до `socket.send`, тихий: ни байтов, ни их base64 в лог.

**Never:** `contracts/`, spine, `src/shared/api/transport.ts`, `package.json`, NetInfo, новые зависимости. Backoff 250…30 000, ping 25 000, критерий компакции, редактор, outbox, sync, purge, rebase. Ослабление проверки кодека в `encodeFrame`. Засев 512 КиБ на staging, эмулятор, `measurements.md`. S4/S5.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Отказ по пределу | `receiveUpdate` вернул `rejected`+`DOCUMENT_TOO_LARGE` | причина в снимке: `limitBytes` из константы; экран `content` + полоска | N/A |
| Следующий успешный апдейт | `receiveUpdate` вернул `applied: true` | причина снята, полоски нет | N/A |
| Повторный такой же отказ | тот же отказ ещё раз | причина та же, экран не меняется | N/A |
| Карантин или пустой исход | `applied: false` без `rejected` | причину не ставит и не снимает | N/A |
| Кадр в лимите | `send(new Uint8Array(1 048 576))`, сокет открыт | `true`, кадр в `sentFrames` | N/A |
| Кадр сверх лимита | `send(new Uint8Array(1 048 577))` | `false`, 0 кадров в сокете, лог молчит | N/A |
| Закрытый сокет | `readyState !== OPEN` | `false`, как раньше | N/A |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/tail/incoming.ts` — отказ уже есть (`DOCUMENT_TOO_LARGE` + `limitBytes`), строка в tail и `Y.Doc` не пишутся. Не менять.
- `src/entities/note/model/noteSession.ts` — `deps.receiveUpdate` типизирован `Promise<unknown>`, результат терялся (~404–417). Добавлено поле вида `documentLimit: NoteSessionDocumentLimit | null`, публикуется в задаче очереди: отказ ставит, `applied: true` снимает, остальное не трогает. Поле добавлено в `INITIAL_NOTE_SESSION_VIEW` и в сравнение `publish`. `markContentUnavailable` не зовётся.
- `src/entities/note/index.ts` — экспорт типа `NoteSessionDocumentLimit` для страницы (публичный API среза).
- `src/entities/note/model/__tests__/noteSession.test.ts` — стенд `createHarness` (~164) и очередь портов (~700). Новый блок: отказ → причина; успех → снята; повтор → та же; карантин и пустой исход → без изменений.
- `src/pages/note-view/model/noteViewState.ts` — `NoteViewInput` + `NoteView`. При `kind: 'content'` отдаётся `documentLimitText`; в остальных видах `null`. Формат текста — `describeDocumentLimit` + `formatByteCount`, без литерала лимита.
- `src/pages/note-view/model/__tests__/noteViewState.test.ts` — `input()` (~53) получает поле `documentLimit: null`. Новые тесты: текст с числом из `PROTOCOL_LIMITS.maxEncodedDocumentBytes`; `unavailable`/`error` текст не несут.
- `src/pages/note-view/ui/NoteViewPage.tsx` — внутри `ScrollView testID="note-view-content"` (~139) полоска `testID="note-view-document-too-large"` (`Box`/`Text` из `@/shared/ui`), без кнопки; заголовок и тело на месте.
- `src/shared/lib/realtime/socket.ts` — `send` (~189): отказ по длине до `socket.send`, лимит из `PROTOCOL_LIMITS` через `../../config/realtime`. Кодек `encodeFrame` не тронут.
- `src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` — новый тест: 1 048 577 → `false` и 0 кадров; 1 048 576 → `true` и 1 кадр; не открытый сокет; лог молчит; скан исходников на второй литерал.
- `src/protocol/__tests__/limits.test.ts` — существующие границы кодека и документа зелёные, файл не менялся.
- Не менять: `NoteViewUnavailable`/`NoteViewError`, `useOpenNote` (поле проходит через `OpenNoteResult extends NoteSessionView`), `contracts/`, spine, backoff, ping.

## Tasks & Acceptance

**Execution:**
- [x] `src/entities/note/model/noteSession.ts` -- читать исход `receiveUpdate`, публиковать/снимать причину -- AC2
- [x] `src/entities/note/index.ts` -- экспорт типа причины -- AC2
- [x] `src/entities/note/model/__tests__/noteSession.test.ts` -- отказ, успех, повтор -- AC2
- [x] `src/pages/note-view/model/noteViewState.ts` -- текст причины в виде `content` -- AC2
- [x] `src/pages/note-view/model/__tests__/noteViewState.test.ts` -- текст, отсутствие в `unavailable`/`error` -- AC2
- [x] `src/pages/note-view/ui/NoteViewPage.tsx` -- полоска внутри контента, без кнопки -- AC2
- [x] `src/shared/lib/realtime/socket.ts` -- отказ по `maxInboundFrameBytes` до сокета -- AC3
- [x] `src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` -- 1 048 577 / 1 048 576, молчание лога -- AC3
- [x] гейты 0 -- AC4

**Acceptance Criteria:**
- Given открытый документ и входящий апдейт сверх предела, when апдейт проходит `receiveRemoteUpdate`, then `rejected: true` с `limitBytes` из константы, а байты документа и `yjs_updates` не меняются.
- Given в `noteSession` пришёл такой отказ, when экран показывает документ, then вид `content`, полоска `note-view-document-too-large` с числом из константы, кнопки нет, `unavailable`/`error` нет; успешный апдейт причину снимает.
- Given открытый фейковый сокет, when в `send` передают 1 048 577 байт, then `false` и 0 кадров; 1 048 576 доходит.
- Given все гейты, when они запущены, then код 0, backoff и ping прежние, `contracts/` и spine без diff.

## Implementation Notes

- Отказ уже был типизирован в контентном слое (E3-S7), поэтому `incoming.ts` не тронут: байты документа и `yjs_updates` не меняются, `limitBytes` берётся из `PROTOCOL_LIMITS.maxEncodedDocumentBytes`.
- `noteSession` читает исход `receiveUpdate` через узкое чтение `unknown` (`readDocumentLimit`), а не приведением типа: `deps.receiveUpdate` остаётся `Promise<unknown>`, поэтому существующие тесты-моки не переписаны, а неизвестный `reason` не становится причиной предела (AD-38).
- Три исхода: отказ ставит причину, `applied: true` снимает, карантин и пустой ответ не трогают. Сравнение причины по значению (`sameDocumentLimit`) добавлено в `publish`, иначе каждый кадр эмитил бы новый снимок.
- Текст причины собран в `noteViewState` (`describeDocumentLimit`): «Правка не принята: документ превысил бы предел 524 288 байт (512 КиБ)». Байты форматируются `formatByteCount` (неразрывный пробел между разрядами), КиБ — производное от того же числа; литерала лимита в `pages` нет.
- Полоска стоит первым ребёнком `Box` внутри `ScrollView testID="note-view-content"`: заголовок и тело остаются на месте, кнопки нет, `unavailable`/`error` не появляются. Это статическая разметка: рендерера в стеке нет, поэтому поведение доказано чистой функцией `resolveNoteView` и тестами её полей.
- `send` отвергает кадр длиннее лимита **до** `socket.send`, поэтому фейковый сокет получает 0 кадров; лог молчит (AD-39). Кодек `encodeFrame` не ослаблен, порядок проверок «disposed/readyState → длина» сохранён.
- Реактивация экрана сбрасывает причину: `idleView` строится из `INITIAL_NOTE_SESSION_VIEW`.
- Число на экране берётся из того же значения, что вернул `receiveRemoteUpdate`, — второй константы нет; тест-скан проверяет отсутствие литералов `1048576` и `524288` в `pages`, `entities` и `shared/lib/realtime`.
- Не тронуты: `contracts/`, spine, `transport.ts`, `package.json`, backoff, ping, критерий компакции, `limits.test.ts`, `useOpenNote`.
- Патч ревью: тест снимка теперь подписывается на контроллер и требует ровно одну эмиссию на отказ (`expect(notifications).toBe(1)`); иначе `publish` мог не позвать слушателей, и полоска не появилась бы при зелёном тесте.
- Гейты: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 1103 (96 файлов), `npm run ci` 0.

## Spec Change Log

## Review Triage Log

Ревью шло тремя линзами (слепой охотник, охотник за краевыми случаями, проверка разрывов верификации), запущенными в этой же сессии: подагентов на этой глубине нет, поэтому линзы выполнены вручную по diff от `baseline_commit`.

- `false` — `readDocumentLimit` принимает `NaN`/`Infinity` в `limitBytes` (`typeof === 'number'`), и полоска напечатала бы «NaN байт». Отказ достижим только с этим полем: `incoming.ts:226` жёстко кладёт `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, других реализаций порта в приложении нет. Ломать нечего.
- `false` — отказ `DOCUMENT_TOO_LARGE` без `limitBytes` теряется (причина не ставится). Тип `ReceiveRemoteUpdateResult` требует `limitBytes` в rejected-ветке, а ветка одна; исход недостижим.
- `low`, reject — КиБ округляется `Math.round(limitBytes / 1024)`, поэтому для лимита, не делимого на 1024, число разошлось бы с байтами в той же строке. Единственное значение — 524 288 (512 КиБ ровно); удаление КиБ ухудшило бы текст ради недостижимого случая.
- `low`, reject — `formatByteCount` усекает дробное и зажимает отрицательное вместо отказа. Единственный вызов — целая константа из контракта; страж здесь не окупается.
- `false` — у полоски нет `accessibilityLabel`. Текст внутри `Text` скринридер читает сам, метка контейнера дублировала бы сообщение; вреда нет.
- `medium`, patch — тест снимка читал только `getView()` и не проверял эмиссию: `publish` мог не позвать слушателей, и полоска не появилась бы при зелёном тесте. Патч: подписка в тесте и `expect(notifications).toBe(1)`.
- `false` — `documentLimit` не сбрасывается в `retry`/`markDeleted`. `retry` на `unavailable` выходит раньше, при `NOTE_DELETED` вид `unavailable` и полоска не рисуется; показать устаревшую причину нечем.
- `false` — причина не снимается на карантине и пустом исходе порта. Так записано в матрице спеки («Карантин или пустой исход») и закреплено тестом; это выбор, а не дыра.
- `false` — тест-скан не смотрит `shared/config`, где мог бы появиться второй литерал. Там реэкспорт `PROTOCOL_LIMITS`, а дубль числа ловит существующий сквозной скан `limits.test.ts` по всему `src`.
- `false` — `documentBytes` из отказа не показывается. AC2 требует число из константы; размер «стало бы» дал бы второе число на экране и не входит в объём.
- `defer` — проводка `note.documentLimit → resolveNoteView` и размещение полоски внутри `note-view-content` не покрыты тестом: рендерера в стеке нет. Запись в `deferred-work.md`; закрыть можно только вместе с рендерером или статическим стражем разметки.


## Verification

**Commands:**
- `npx tsc --noEmit` -- expected: 0
- `npx oxlint` -- expected: 0
- `npx steiger ./src` -- expected: 0
- `npx vitest run` -- expected: 0
- `npm run ci` -- expected: 0
- `npx vitest run src/protocol/__tests__/limits.test.ts` -- expected: 0
- `npx vitest run src/shared/lib/realtime` -- expected: 0
- `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` -- expected: 0
- `npx vitest run src/pages/note-view` -- expected: 0
