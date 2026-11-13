---
story: E3H-S3
epic: E3H
title: "Предел документа виден на экране, кадр длиннее 1 МиБ не уходит в сокет"
status: ready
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

- [ ] Результат `DOCUMENT_TOO_LARGE` доходит до экрана. Документ и `yjs_updates` не меняются.
- [ ] `note-view-document-too-large` внутри контента. Заголовок и тело видны. Кнопки нет. Не `unavailable`.
- [ ] `send` режет 1 048 577 до сокета. 1 048 576 проходит. Содержимое не логируется.
- [ ] Одна константа на лимит. Кодек не ослаблен.
- [ ] Гейты 0. Коммит `feat(E3H-S3): …` делает разработчик стори.

## Отчёт по сборке

Заполняется после реализации. В нарезке пуст.
