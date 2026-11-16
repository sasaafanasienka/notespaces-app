---
story: E9-S5
epic: E9
title: "Офлайн, предел, read-only и conformance"
status: ready
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: [E9-S3]
ad: [AD-5, AD-30, AD-34, AD-35, AD-36, AD-38, AD-43, AD-44, AD-55]
requirements: [FR1, FR2, FR6, FR7, FR8, FR9, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR5, AR6, AR7, AR11, AR12]
---

# E9-S5 — Офлайн, предел, read-only и conformance

## Цель

Сделать обещание офлайна правдой для чек-листа: правка без сети durable и **доезжает** после reconnect;
неподтверждённый хвост открытой заметки (`acked = 0`, `quarantined = 0`) переотправляется в порядке `seq`
существующим `sendUpdate`, без `acked`, без нового триггера и без перестановки порядка AD-30. Предел
документа и неизвестная схема не врут; чужое поколение и отзыв доступа не применяются; фикстуры
`yjsSchema` исполняются на пути записи.

Четыре правила, которые здесь появляются и больше нигде не проверяются:

1. **«Durable» ≠ «доехало».** Сегодня после upgrade клиент отправляет только `sync-step-1`
   (`src/shared/lib/realtime/engine.ts:583–609`), а `sendUpdate` (`:249`) отправляет отдельный локальный
   апдейт. Правка, сделанная без сети, остаётся строкой `acked = 0` и **сама не отправляется** — это названо
   в `deferred-work.md` (E5-S2: «повторной отправки хвоста в коде нет»). Для чек-листа это означало бы
   «сохранилось, но никуда не поехало», поэтому эпик закрывает ровно этот шов.
2. **Переотправка — не второй триггер и не шаг сессии.** Она происходит на уже существующем событии
   «соединение установлено» (подписка на статус уже есть в `noteSession.ts:714`), а не по таймеру, не по
   новому поводу синхронизации и не внутри оркестратора. Порядок AD-30 не переставляется.
3. **`acked` ставит только DV.** Переотправка не подтверждает: она отправляет те же байты и ничего не
   пишет в базу (AD-5, AD-34 + Q1).
4. **Предел и схема — существующие.** Одна константа (`PROTOCOL_LIMITS.maxEncodedDocumentBytes`, 524 288),
   одно измерение (`document/measure.ts`), один отказ (`DOCUMENT_TOO_LARGE` с `limitBytes`), одна полоска
   (`note-view-document-too-large`); неизвестная `schemaVersion` выключает правку и ничего не персистит.

## User story

Как пользователь, я хочу править список в метро без сети и быть уверенным, что после возврата связи правка
доедет сама, — а если заметка слишком большая или схема новее приложения, я хочу увидеть это честно и не
потерять уже написанное.

## Acceptance Criteria

**AC1 — Офлайн: durable, и после reconnect доезжает.**
**Given** правку чек-листа без сети (`send` возвращает `false`),
**Then** в `yjs_updates` есть строка с этими байтами, `acked = 0`, `quarantined = 0`, документ и текст
пунктов не потеряны, исключения нет, экран показывает «не сохранено» как состояние, а не как потерю,
**And** **Given** соединение установилось (`status === 'connected'`), **When** срабатывает переотправка,
**Then** строки этой `(noteId, generation)` уходят в порядке `seq`, байты каждой — ровно те, что в строке,
через `sendUpdate` (кадр — существующий `encodeSyncUpdateFrame`),
**And** повторный `connected` повторяет отправку идемпотентно (Yjs-апдейт применяется сервером один раз),
**And** `acked` после переотправки **не** меняется: `Select-String` по `resend.ts` не находит `acked = 1`,
`markAcked`, `deleteAcked`; новая строка в `yjs_updates` не появляется.

**AC2 — Что не переотправляется.**
**Given** строка `quarantined = 1`,
**Then** она не отправляется (AD-35: поколение не совпало),
**And** **Given** строка другой `generation`, **Then** она не отправляется и не смешивается с текущей,
**And** **Given** `send` вернул `false` на середине списка, **Then** переотправка останавливается и
оставшиеся строки ждут следующего `connected` (никакого цикла и таймера),
**And** **Given** заметка закрыта (`session.closing`), **Then** переотправка не начинается.

**AC3 — Предел документа: существующий отказ и существующая полоска.**
**Given** правку, после которой документ стал бы больше `PROTOCOL_LIMITS.maxEncodedDocumentBytes`
(524 288),
**Then** отказ `DOCUMENT_TOO_LARGE` с `limitBytes`, ни строки `yjs_updates`, ни кадра, документ байт-в-байт
прежний,
**And** экран показывает **существующую** полоску `note-view-document-too-large` с числом из `limitBytes`
(тот же словарь, что у `TEXT`-редактора: `noteViewState.ts:216`, `:293–300`), второго экрана, второго
текста и второй кнопки нет,
**And** **Given** 100 КиБ текста в пунктах, **Then** правка проходит: порог и коэффициент § G.1 не
пересматриваются, новых порогов не вводится,
**And** второго литерала нет: `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern
"524288"` даёт только `src/protocol/limits.ts` (и тесты-стражи), второго измерения нет — используется
`readLocalDocumentLimit` (`tail/outgoing.ts:103–112`).

**AC4 — Read-only по схеме, чужое поколение и отзыв доступа.**
**Given** `meta.schemaVersion = 2`,
**Then** правка выключена, ни строки, ни кадра, документ байт-в-байт прежний, экран показывает
`SCHEMA_UNSUPPORTED` (AD-43),
**And** **Given** `epoch` сменился (logout/новый пользователь) между постановкой правки и её применением,
**Then** правка не применяется и не персистится (AD-36): проверяется на порту сессии с инъекцией смены
`epoch`,
**And** **Given** отозванный доступ (`ACCESS_REVOKED`/`isNoteFenced`), **Then** `ContentError('ACCESS_REVOKED')`
до кодирования кадра и до записи (AD-32 шаг 1 — fence), порядок барьера не переставляется и второй путь
чистки не появляется,
**And** **Given** ответ старого поколения в очереди кадров, **Then** он отбрасывается до применения
(существующее поведение сессии; тест закрепляет, что чек-лист его не обходит).

**AC5 — Conformance: фикстуры исполняются на пути записи.**
**Given** `contracts/fixtures.yaml` → `yjsSchema`,
**Then** пустой CHECKLIST-документ принимается: чтение даёт `[]`, корень `items` не создаётся чтением,
запись первого пункта создаёт его и не ломает `meta`/`title`,
**And** трасса `duplicate checklist item id` даёт `CHECKLIST_DUPLICATE_ITEM_ID` (эквивалент
`DOCUMENT_SCHEMA_INVALID`) **целиком**, без частично применённого изменения,
**And** элемент со строковым `text` и элемент с неизвестным полем отвергаются типизированно (S1) — на чтении
**и** при попытке записи,
**And** фикстуры `sync` и `noteLifecycle` не переписаны; неисполнимое названо с причиной (AD-44).

**AC6 — Компакция не ослаблена и второго критерия нет.**
**Given** удаление пункта (delete set),
**Then** компакция по-прежнему впитывает структуры по `Y.diffUpdate(pending, dv)` и сохраняет delete set
отдельной pending-строкой `(note_id, generation)` с `acked = 0` (AD-34 + Q1),
**And** чек-лист не добавляет «второй критерий» и не зовёт компакцию сам: единственный вызывающий —
существующий шаг сессии,
**And** страж delete set на месте и зелёный (существующий тест, не новый), `acked` для DS-строки не
появляется ни на одном пути чек-листа.

**AC7 — Гейты и границы.**
**Given** полный прогон,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** стражи лимитов не дублируются и остаются зелёными: `src/protocol/__tests__/limits.test.ts`
(`:50–55` — 1 048 576 / 921 600 / 16 384 / 524 288 / 524 288),
`src/shared/lib/content/document/__tests__/documentLimit.test.ts` (ловит литерал `524288` во всём `src`),
`src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts`,
**And** `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без
diff; новых зависимостей нет; схема v7, миграций нет,
**And** переписанные ожидания названы с причиной: `noteSession.test.ts` (добавлена переотправка при
`connected` — новое поведение, старые утверждения о шагах не меняются, если переотправка не мешает им),
`yjsSchemaFixtures.test.ts` (S1: `addItem` пишет `Y.Text`).

## Файлы/пути

- `src/shared/lib/content/tail/resend.ts` — **новый**: `resendPendingTail({noteId, generation, send,
  openDatabase?})`. Читает `readTail` (существующий репозиторий, `tailRepository.ts:210–221`), фильтрует
  `acked === false && quarantined === false`, сортирует по `seq`, отправляет через `send`, останавливается на
  первом `false`. Ничего не пишет в базу; возвращает `{sent, remaining}`.
- `src/shared/lib/content/index.ts` — публичный API: `resendPendingTail`.
- `src/entities/note/model/noteSession.ts` — **правится**: в существующей подписке на статус (`:714`,
  `unsubscribeStatus`) на переход в `connected` вызывается переотправка для текущей `(noteId, generation)`;
  тот же `epoch`-guard, тот же `closing`, та же очередь. Нового триггера, таймера и оркестратора нет.
- `src/entities/note/model/checklistEditorState.ts` — **правится**: состояние «не сохранено» для строки и
  счётчик неподтверждённых строк (без текста пунктов, AD-39).
- Тесты: `src/shared/lib/content/tail/__tests__/resend.test.ts` (новый, настоящая SQLite),
  `src/entities/note/model/__tests__/noteSession.test.ts` (+переотправка, фейковый сокет/статус),
  `src/test/__tests__/checklistLimits.test.ts` (новый: предел, read-only, epoch, fence),
  `src/test/contract/yjsSchemaFixtures.test.ts` (+исполнение на пути записи).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/realtime/engine.ts:583–609` — на upgrade отправляется только `encodeSyncStep1Frame`;
  переотправки хвоста нет. `:249` — `sendUpdate` есть, но зовётся только из пути локальной правки
  (`noteSession.ts:1125`).
- `src/shared/lib/content/tail/tailRepository.ts:210–221` — `readTail` уже отдаёт `acked` и `quarantined`
  (`tail/types.ts:20–30`); нового SQL и новой таблицы не нужно.
- `deferred-work.md` (пункт E5-S2) — «повторной отправки хвоста в коде нет: `listPending` зовётся только
  компакцией, `readTail` — только открытием». Эта стори закрывает шов для открытой заметки и **не**
  утверждает, что закрыла вопрос подтверждения удалений (вариант B остаётся вне объёма).
- `src/entities/note/model/noteSession.ts:714` — подписка на статус уже создаётся один раз на сессию; её
  обработчик сегодня публикует статус, но ничего не отправляет.
- `src/shared/lib/content/document/editability.ts` и `document/measure.ts` — предел и read-only уже есть;
  второго измерения и второй константы нет и не появляется.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/tail
npx vitest run src/shared/lib/content
npx vitest run src/entities/note
npx vitest run src/test/__tests__/checklistLimits.test.ts
npx vitest run src/test/contract
npx vitest run src/protocol
npx vitest run src/shared/lib/realtime
npx vitest run
npm run ci
```

Переотправка не подтверждает и не пишет в базу (AC1, AC2):

```text
Select-String -Path src\shared\lib\content\tail\resend.ts -Pattern "acked|markAcked|deleteAcked|appendUpdate|withExclusiveTransaction|INSERT|UPDATE"
Select-String -Path src\shared\lib\content\tail\resend.ts -Pattern "seq|quarantined|send\("
```

Первая команда обязана дать только чтение `acked`/`quarantined` в фильтре (никаких `markAcked`/`deleteAcked`
и никаких записей); вторая — подтверждает порядок по `seq`.

Лимит и его единственность (AC3):

```text
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "524288"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "maxEncodedDocumentBytes"
```

Во второй — только `src/protocol/limits.ts`, `shared/config`, `document/measure.ts`-потребители,
`tail/outgoing.ts`, `noteSession.ts` и тесты-стражи; новой константы нет.

Read-only, epoch, fence (AC4):

```text
Get-ChildItem -Recurse src\shared\lib\content\checklist,src\entities\note\model\checklistEditorState.ts -Include *.ts | Select-String -Pattern "SCHEMA_UNSUPPORTED|DOCUMENT_TOO_LARGE|ACCESS_REVOKED"
Select-String -Path src\entities\note\model\noteSession.ts -Pattern "epoch|closing|active !== session"
```

Read-only и пределы взяты существующими кодами, а не новыми.

Conformance (AC5):

```text
npx vitest run src/test/contract/yjsSchemaFixtures.test.ts
Select-String -Path src\test\contract\yjsSchemaFixtures.test.ts -Pattern "Y.Text|YText|new Y.Text"
git diff --stat -- src/test/contract
```

Вторая команда непустая (фикстура пишет `Y.Text`); третья — только ожидаемые правки одного файла,
`sync`/`noteLifecycle` без diff.

## Вне объёма

Заголовок (S4, закрыт до этой стори), сквозной сценарий и замер (S6). Подтверждение удаления (вариант B,
контракт 1.2.0) — **вне объёма**: переотправка доставляет байты, но не подтверждает их, DS-строка остаётся
`acked = 0`. Серверная чистка `Y.Doc` и rebase (Q2), переотправка хвоста **неоткрытых** заметок и фоновая
синхронизация (только foreground: триггеры-сессия, жест, локальный коммит; фон не вводится), повторная
отправка после `4002`/`1008` вне назначенных кодов закрытия, новые зависимости, правки `contracts/`, спины,
`transport.ts`, `src/protocol/`, `package.json`, миграции и новые таблицы.

Долги, которые эта стори **не** закрывает и не прячет: R7/awareness, вариант B, Q2, долги E4 (исход
применения апдейта в мосте; цена проверки предела платится на каждой правке чек-листа и **не**
оптимизируется), Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины,
перенос переотправки на неоткрытые заметки (сегодня — только открытая).

## Ссылки на AD

- **AD-5** — durable before ack: подтверждается только доказанное; отправка не является подтверждением.
- **AD-30** — один оркестратор и фиксированный порядок сессии; переотправка не добавляет шага, триггера и
  второго владельца outbox/курсора.
- **AD-34** (+ Q1) — компакция только по `DURABLE_STATE_VECTOR`; структуры и delete set разделены; второго
  критерия нет.
- **AD-35** — generation: карантинные строки не применяются и не отправляются; автоматического rebase нет.
- **AD-36** — сессия переживает офлайн; ответ/правка старого `epoch` отбрасываются до применения.
- **AD-38** — типизированные отказы: неизвестный код не маппится.
- **AD-43** — неизвестная `schemaVersion` — read-only; документ не по схеме не персистится.
- **AD-44** — conformance как часть готовности: фикстуры исполняются на клиентских путях.
- **AD-55** — бюджет контента: строки `acked = 0` защищены от вытеснения, и переотправка не снимает эту
  защиту.

## Задачи (чеклист)

- [ ] `resendPendingTail`: чтение `readTail`, фильтр `acked = 0 && !quarantined`, порядок `seq`, остановка на
      `false`, ничего не пишет, `acked` не ставит.
- [ ] `content/index.ts`: публичный API переотправки.
- [ ] `noteSession`: на `connected` — переотправка текущей `(noteId, generation)`; `epoch`/`closing`-guard;
      без нового таймера и триггера.
- [ ] Тест: офлайн-правка → строка `acked = 0` → `connected` → те же байты ушли в порядке `seq` → `acked` не
      изменился; повторный `connected` идемпотентен.
- [ ] Тест: `quarantined`/чужая generation не отправляются; `send === false` останавливает очередь.
- [ ] Тест: предел → `DOCUMENT_TOO_LARGE` + существующая полоска; 100 КиБ проходят.
- [ ] Тест: `schemaVersion = 2`, смена `epoch`, `ACCESS_REVOKED` — ни строки, ни кадра.
- [ ] Тест conformance: пустой CHECKLIST, дубликат `id` целиком, строковый `text`, неизвестное поле.
- [ ] Проверить, что стражи `limits.test.ts` / `documentLimit.test.ts` / `socketFrameCeiling.test.ts`
      зелёные и не дублированы; DS-строка `acked = 0` на месте.
- [ ] Гейты 0; границы без diff. Коммит `feat(E9-S5): …` делает разработчик стори.

## Отчёт по сборке
