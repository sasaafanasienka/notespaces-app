---
story: E3H-S3
epic: E3H
title: "Предел документа виден на экране, кадр длиннее 1 МиБ не уходит в сокет"
status: done
baseline_commit: ee4204a
depends_on: [E3H-S2]
ad: [AD-5, AD-33, AD-34, AD-38, AD-39, AD-41]
requirements: [FR3, FR4, NFR1, NFR4, NFR5, UX-DR1, AR4, AR5]
---

# E3H-S3 — Предел документа на экране и потолок кадра в send

## Цель

Закрыть две дыры лимита, которые уже описаны контрактом и почти реализованы не там. Входящий апдейт,
после которого документ больше 524 288 байт, уже не пишется (`receiveRemoteUpdate` возвращает
`DOCUMENT_TOO_LARGE`), но экран результат не читает и молчит. `socket.send` длину не смотрит: сырой
кадр длиннее 1 048 576 байт ушёл бы на провод, сервер закрыл бы сокет `1009`, а клиент на `1009` не
переподключается.

Зависит от E3H-S2: причина предела — полоска внутри уже открытого контента, не новый полный экран и не
слияние `error` с `unavailable`.

## User story

Как пользователь, я хочу остаться на тексте заметки и увидеть, что чужая правка не принята, потому что
документ стал бы слишком большим, и чтобы приложение само не отправляло кадр, который разорвёт соединение.

## Acceptance Criteria

**AC1**
**Given** открытый `Y.Doc` и входящий апдейт, после применения которого
`Y.encodeStateAsUpdate` был бы длиннее `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288),
**When** апдейт проходит `receiveRemoteUpdate`,
**Then** результат `{ applied: false, rejected: true, reason: 'DOCUMENT_TOO_LARGE', limitBytes }`,
`limitBytes` равен этой константе,
**And** байты документа и строки `yjs_updates` этой заметки те же, что до вызова,
**And** второй константы лимита нет: литерал `524288` не появляется в `pages`, `entities` и `realtime`
вне уже существующего `src/protocol/limits.ts` и тестов.

**AC2**
**Given** `noteSession` получил этот результат (сейчас `onUpdate` вызывает `receiveUpdate` и результат
игнорирует),
**When** экран уже показывает документ,
**Then** вид остаётся `content`: `note-view-content` на месте, заголовок и тело не заменяются,
**And** внутри контента видна причина с `testID="note-view-document-too-large"`: правка не принята,
документ превысил бы лимит; число на экране берётся из константы, не из второго литерала,
**And** нет кнопки повтора и нет перехода на `note-view-unavailable` или `note-view-error`,
**And** `markContentUnavailable` для этого отказа не вызывается,
**And** следующий успешно применённый апдейт причину снимает; повторный такой же отказ оставляет её,
**And** причина — эфемерное состояние экрана, в SQLite она не пишется (AD-41).

**AC3**
**Given** `RealtimeSocket.send` (`src/shared/lib/realtime/socket.ts`) и открытый фейковый сокет,
**When** в `send` передают `Uint8Array` длины `PROTOCOL_LIMITS.maxInboundFrameBytes + 1` (1 048 577),
**Then** метод возвращает отказ (`false`), `socket.send` не вызывается, очередь отправленных кадров
пуста,
**And** кадр длины ровно 1 048 576 до сокета доходит (сокет открыт, не `disposed`),
**And** в `console` нет байтов кадра и нет их base64; допустимы длина и код отказа,
**And** лимит читается из `PROTOCOL_LIMITS.maxInboundFrameBytes`, второй константы нет,
**And** проверка кодека в `encodeFrame` не ослабляется: эта дыра именно у сырого `send`.

**AC4**
**Given** гейты,
**When** запускаю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** backoff остаётся 250…30 000, ping остаётся 25 000, `contracts/` и spine без diff.

Засев документа на 512 КиБ на staging этой стори не нужен и запрещён: это ворота редактора (Q2).
Доказательство — vitest.

## Файлы/пути

- `src/shared/lib/content/tail/incoming.ts` — отказ уже есть; не ослаблять и не писать строку при отказе
- `src/entities/note/model/noteSession.ts` — прочитать результат `receiveUpdate` и опубликовать причину
- `src/entities/note/model/__tests__/noteSession.test.ts`
- `src/pages/note-view/model/noteViewState.ts` — поле причины при виде `content`, не новый полный экран
- `src/pages/note-view/model/__tests__/noteViewState.test.ts`
- `src/pages/note-view/ui/NoteViewPage.tsx` — `testID="note-view-document-too-large"` внутри
  `note-view-content`, без кнопки
- `src/shared/lib/realtime/socket.ts` — отказ до `socket.send`
- `src/shared/lib/realtime/__tests__/` — тест 1 048 577 / 1 048 576 и молчание лога о содержимом
- `src/protocol/__tests__/limits.test.ts` — существующие границы кодека остаются зелёными

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/protocol/__tests__/limits.test.ts
npx vitest run src/shared/lib/realtime
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts
npx vitest run src/pages/note-view
```

## Вне объёма

Смена критерия компакции и тест delete set (S5). Повтор базы и счётчики (S4). Строка списка и GET
вытеснения (S2), кроме того, что баннер не имеет права их сломать. Серверная чистка Y.Doc, клиентский
rebase, замер тела 50/100 КиБ. Редактор и проверка лимита на своей правке — тот же текст причины, если
понадобится позже, но ввод в эту стори не входит. Новые зависимости, правка `contracts/` и spine,
логирование байтов кадра.

## Ссылки на AD

- AD-5 — клиент не отправляет кадр сверх лимита; проверка до провода.
- AD-33 — `1009` не переподключается, поэтому клиент обязан не доводить до него.
- AD-34 — документ не превышает 512 КиБ, предел показывается, уже записанное остаётся.
- AD-38 — отказ типизирован (`DOCUMENT_TOO_LARGE`), не подменяется другим кодом.
- AD-39 — содержимое кадра не логируется.
- AD-41 — причина предела не становится второй проекцией в SQLite.

## Задачи (чеклист)

- [x] Результат `DOCUMENT_TOO_LARGE` доходит до экрана. Документ и `yjs_updates` не меняются.
- [x] `note-view-document-too-large` внутри контента. Заголовок и тело видны. Кнопки нет. Не `unavailable`.
- [x] `send` режет 1 048 577 до сокета. 1 048 576 проходит. Содержимое не логируется.
- [x] Одна константа на лимит. Кодек не ослаблен.
- [x] Гейты 0. Коммит `feat(E3H-S3): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Отказ по пределу документа перестал теряться на пути к экрану, а сырой `send` перестал отдавать в провод кадры сверх лимита.

- `src/entities/note/model/noteSession.ts` — добавлен `NoteSessionDocumentLimit` и поле снимка `documentLimit`. Задача очереди, которая раньше вызывала `deps.receiveUpdate` и выбрасывала результат, теперь читает исход узким чтением `unknown` (`readDocumentLimit`): `rejected` + `DOCUMENT_TOO_LARGE` ставит причину с `limitBytes`, `applied: true` снимает, карантин и пустой ответ не трогают. Сравнение `sameDocumentLimit` добавлено в `publish`, иначе каждый кадр эмитил бы новый снимок. `markContentUnavailable` не зовётся, в SQLite ничего не пишется: состояние живёт в React-снимке (AD-41).
- `src/entities/note/index.ts` — тип `NoteSessionDocumentLimit` в публичном API среза, чтобы страница не импортировала движок.
- `src/pages/note-view/model/noteViewState.ts` — `NoteViewInput.documentLimit` и `NoteView.documentLimitText`; текст собирают `describeDocumentLimit` и `formatByteCount`: «Правка не принята: документ превысил бы предел 524 288 байт (512 КиБ)». Число — то же значение, что контентный слой положил из `PROTOCOL_LIMITS.maxEncodedDocumentBytes`; литерала лимита в `pages`/`entities`/`realtime` нет. Текст есть только у вида `content`; у `unavailable`, `error`, `loading` он `null`.
- `src/pages/note-view/ui/NoteViewPage.tsx` — полоска первым ребёнком внутри `ScrollView testID="note-view-content"`, `testID="note-view-document-too-large"`, без кнопки; заголовок и тело остаются на месте.
- `src/shared/lib/realtime/socket.ts` — `send` проверяет `bytes.length > PROTOCOL_LIMITS.maxInboundFrameBytes` до `socket.send` и возвращает `false`, ничего не логируя (AD-39). Кодек `encodeFrame` не тронут.
- Тесты: новый `src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` (1 048 577 → `false` и 0 кадров, 1 048 576 → `true` и 1 кадр, не открытый сокет, молчание консоли, скан на второй литерал), блок в `noteSession.test.ts` (отказ, снятие успехом, повтор, карантин/пустой исход, эмиссия подписчику) и блок в `noteViewState.test.ts` (вид, число из константы, отсутствие в `unavailable`/`error`, заголовок и тело).
- Не тронуты: `incoming.ts` (отказ уже был типизирован), `contracts/`, spine, `src/shared/api/transport.ts`, `package.json`, backoff 250…30 000, ping 25 000, критерий компакции, `limits.test.ts`, `useOpenNote`, `NoteViewUnavailable`/`NoteViewError`.

**Старые ожидания.** Переписывать чужие ожидания не пришлось: отказ `DOCUMENT_TOO_LARGE` в контентном слое уже был и уже проверялся (`limits.test.ts`, E3-S7). Тест-стенд `noteSession` не менялся по форме — `deps.receiveUpdate` намеренно остался `Promise<unknown>`, поэтому моки `async () => undefined` в существующих тестах не переписаны; новый код читает исход без приведения типа. Единственная правка существующего теста — новый блок и импорт `PROTOCOL_LIMITS`; в `noteViewState.test.ts` хелпер `input()` получил `documentLimit: null`, потому что поле входа стало обязательным.

**Числа гейтов.** `npx tsc --noEmit` — 0; `npx oxlint` — 0 (288 файлов); `npx steiger ./src` — 0; `npx vitest run` — 0, `Test Files 96 passed (96)`, `Tests 1103 passed (1103)`; `npm run ci` — 0. Точечные прогоны: `limits.test.ts` 15/15, `src/shared/lib/realtime` 13 файлов / 140 тестов, `noteSession.test.ts` 38/38, `src/pages/note-view` 2 файла / 26 тестов. `contracts/` и spine без diff, backoff и ping не менялись.

**Отклонения.** (1) Экран не рендерится в тестах: в закреплённом стеке нет `react-test-renderer`/`@testing-library/react-native`, а добавлять зависимость стори запрещает. Поэтому размещение полоски внутри `note-view-content` и отсутствие кнопки доказаны кодом, а поведение — чистой функцией `resolveNoteView` и тестами её полей; разрыв записан в `deferred-work.md`. (2) Ревью этого прохода выполнено тремя линзами в самой сессии: подагентов на этой глубине нет, поэтому вместо запуска детей линзы применены вручную к diff от `baseline_commit`; триаж — в спеке. Один finding (`medium`, patch) закрыт сразу: тест снимка теперь требует ровно одну эмиссию подписчику. Остальные отклонены как недостижимые либо косметические; один ушёл в `deferred-work.md`. (3) Засев 512 КиБ, эмулятор и `measurements.md` не использовались — доказательство vitest, как и записано в стори.

**Открытые вопросы.** Нет. Закрыты два пункта, висевшие в `deferred-work.md` с E3-S7: показ `DOCUMENT_TOO_LARGE` пользователю и проверка лимита 1 MiB именно в `RealtimeSocket.send`.

