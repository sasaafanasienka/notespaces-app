---
story: E10-S4
epic: E10
title: "Отказ входящего дубликата и read-only с причиной"
status: done
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: [E10-S3]
ad: [AD-5, AD-27, AD-34, AD-35, AD-38, AD-43, AD-44]
requirements: [FR4, FR5, FR6, FR7, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR5, AR6, AR7, AR9, AR10, AR11, AR12]
---

# E10-S4 — Отказ входящего дубликата и read-only с причиной

## Цель

Не дать входящему апдейту испортить документ. Сегодня `receiveRemoteUpdate` (`incoming.ts:182–273`)
проверяет конверт, generation и **размер** (`:206–232`), но не проверяет схему документа: апдейт, который
после слияния даёт два живых пункта с одним `id`, персистится в `yjs_updates` и применяется к `Y.Doc`, а
отказ появляется позже — у читателя, уже после изменения документа. Решение 2 требует обратного:
типизированный отказ **входящего** апдейта, локальная мутация не применяется, документ не «чинится», экран
read-only с причиной, а два офлайн-клиента, переставившие один пункт, сходятся в отказ, а не в «первый
победил».

Почему проверка обязана стоять на копии и до записи. Порядок входящего пути — «сначала строка, потом
применение» (AD-5, AD-34). Если проверять форму после `appendUpdate`, отказ оставил бы в хвосте строку,
которую нельзя применить; если после `Y.applyUpdate` — пришлось бы откатывать уже изменённый документ. Оба
исхода запрещены: состояние обязано остаться прежним, а строка — не появиться.

Три правила, которые здесь появляются:

1. **Форма проверяется на копии, отказ — целиком.** Копия документа собирается существующим способом
   (`Y.encodeStateAsUpdate` → `Y.applyUpdate`), форма — существующим читателем чек-листа
   (`readChecklistItems`, `read.ts:130–135`); второго описания формы нет. Отказ атомарен: дубликат `id`,
   неизвестное поле, строковый `text` — одна и та же ветка с разными кодами.
2. **Отказ не «лечится» и не паркуется.** Это не карантин непонятных байтов: байты понятны, документ после
   них не проходит схему v1. Строки нет, `yjs_snapshot` не тронут, `notes.title` не пересчитывается (AD-43,
   AD-26), карантин не создаётся.
3. **Коллизия видна и снимается сигналом.** Сессия публикует код отказа; экран чек-листа становится
   read-only с причиной (строки пунктов остаются видимыми), локальные правки получают тот же код; когда
   второго клиента больше нет в awareness или приходит чистый входящий апдейт, коллизия снимается и правка
   снова доступна.

## User story

Как участник совместной работы, я хочу, чтобы чужая правка, которая ломает документ, была отвергнута целиком
и объяснена, а не применена наполовину, — чтобы я видел честное «правка не принята, документ вне схемы» и не
терял собственные пункты.

## Acceptance Criteria

**AC1 — Входящий дубликат `id` отвергается целиком и до записи.**
**Given** входящий апдейт, после применения которого к копии документа два живых пункта имеют один `id`,
**When** он принимается (`receiveRemoteUpdate`),
**Then** результат типизирован: `{ applied: false, rejected: true, reason: 'DOCUMENT_SCHEMA_INVALID', code:
'CHECKLIST_DUPLICATE_ITEM_ID' }` (эквивалент контрактного `DOCUMENT_SCHEMA_INVALID`; фикстура
`duplicate checklist item id`, `atomic: true`),
**And** в `yjs_updates` **не** появилось строки (ни чистой, ни карантинной), `Y.encodeStateAsUpdate` живого
документа до/после совпадает побайтово, `yjs_snapshot` не тронут,
**And** `notes.title` не пересчитывается: `titleWriter.schedule` не вызван ни разу (AD-26, AD-43).

**AC2 — Та же ветка для остальных нарушений формы v1.**
**Given** входящий апдейт, добавляющий элемент с неизвестным полем,
**Then** `{ applied: false, rejected: true, reason: 'DOCUMENT_SCHEMA_INVALID', code:
'CHECKLIST_UNSUPPORTED_ITEM' }`, след тот же — ноль строк, байты прежние;
**Given** элемент со строковым `text`, **Then** `CHECKLIST_UNSUPPORTED_TEXT`, тот же след,
**And** коды берутся из существующего словаря `CHECKLIST_ERROR_CODES`, второго словаря не появляется.

**AC3 — Легитимный входящий апдейт не меняет поведения.**
**Given** апдейт, добавляющий чужой пункт или меняющий текст существующего,
**Then** порядок прежний: `appendUpdate` (`quarantined = 0`) → `Y.applyUpdate` → `titleWriter.schedule`;
результат `{ applied: true, seq }`,
**And** существующие ожидания `incoming.test.ts` (generation mismatch → карантин, превышение документа →
`DOCUMENT_TOO_LARGE`, нечитаемые байты → карантин `SCHEMA_UNSUPPORTED`) остаются зелёными; новые исходы
**добавлены**, старые не переписаны,
**And** контрактный тип результата расширен так, что потребитель, знающий только `DOCUMENT_TOO_LARGE`, не
ломается (второй формы отказа не «приклеено» к старой).

**AC4 — Коллизия видна экрану и объяснена.**
**Given** сессия получила отказ входящего апдейта,
**When** экран открыт,
**Then** `NoteSessionView.checklistCollisionCode === 'CHECKLIST_DUPLICATE_ITEM_ID'` (поле эфемерное, в SQLite
не пишется),
**And** модель чек-листа даёт read-only: `canAdd`/`canEditText`/`canRemove`/`canMoveUp`/`canMoveDown` ложны,
**And** строки пунктов остаются видимыми (read-only не значит «пусто»): `rows` в порядке документа,
`empty` не подменяется,
**And** причина показана существующей полосой read-only с новым `testID` `note-view-checklist-collision`,
объявленным в словаре страницы; текст причины — из словаря, а не литерал в JSX; ни одного нового экрана,
маршрута или второго текста нет.

**AC5 — Локальная правка при коллизии не создаёт ошибку второго рода.**
**Given** коллизия активна,
**When** пользователь пытается добавить/править/удалить/переставить пункт через порт,
**Then** `{ ok: false, code }` с кодом коллизии, ни строки `yjs_updates`, ни кадра, документ байт-в-байт
прежний,
**And** отказ не снимает коллизию и не запускает второй путь записи; кнопки недоступны моделью, а не
`disabled`-логикой в разметке.

**AC6 — Коллизия снимается, когда сигнал пуст, и правка снова работает.**
**Given** второго клиента больше нет в awareness (`checklistPeers = 0`) или пришёл входящий апдейт, который
применяется чисто,
**When** сессия пересчитывает состояние,
**Then** `checklistCollisionCode === null`, экран снова редактируем, перестановка снова доступна и даёт ровно
одну строку `yjs_updates`,
**And** это названное правило («коллизия живёт, пока виден другой клиент или пока не пришёл чистый апдейт»),
а не забытый сброс; в отчёте стори оно записано явно,
**And** **Given** отказ по коллизии, **Then** собственный документ клиента остаётся валидным: локальные
пункты не удалены, `id` не переиспользованы, читатель на своём документе не бросает.

**AC7 — Conformance, границы и гейты.**
**Given** фикстура `yjsSchema` с дубликатом `id`,
**Then** её трасса исполняется на входящем пути: отказ, атомарность, документ не изменён (AD-44),
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/` — без diff; схема v7, миграций и новых таблиц нет; `SESSION_SCOPED_TABLES` — те же восемь,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0; в
логах и evidence — только коды и счётчики (AD-39).

## Файлы/пути

- `src/shared/lib/content/tail/incoming.ts` — **правится**. Новый исход `rejected` с
  `reason: 'DOCUMENT_SCHEMA_INVALID'` и `code` из словаря чек-листа; проверка формы на копии — **между**
  проверкой размера и `appendUpdate`, тем же `readChecklistItems` (второго описания формы нет); при отказе
  ни `appendUpdate`, ни `Y.applyUpdate`, ни `titleWriter.schedule`. Карантинная ветка не используется.
- `src/shared/lib/content/document/schema.ts` — **только чтение**: `readDocumentShape` уже даёт
  `schemaVersion`/`noteType`; поведение не меняется.
- `src/shared/lib/content/checklist/read.ts` — **только чтение**: коды и отказ на дубликат переиспользуются.
- `src/entities/note/model/noteSession.ts` — **правится**. `NoteSessionView` получает
  `checklistCollisionCode: string | null` (в `INITIAL_NOTE_SESSION_VIEW` — `null`); `onUpdate`
  (`:975–987`) читает новый исход и публикует код; снятие — в подписке на awareness (S2) и при успешном
  входящем апдейте; `applyChecklistMutation`/`reorderChecklistItem` возвращают отказ при активной коллизии.
- `src/entities/note/model/checklistEditorState.ts` — **правится**. Вход получает
  `collisionCode?: string | null`; при нём `editable = false`, все `can*` ложны, `collisionCode` пробрасывается
  в состояние; строки не исчезают.
- `src/pages/note-view/model/noteViewState.ts` — **правится**. Вход получает `checklistCollisionCode`;
  `readOnlyText` для чек-листа формируется из нового словаря причины (один код + fallback), `kind` остаётся
  `checklist` (экран тот же).
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится**. Полоса `note-view-checklist-collision` (текст
  пропсом), `testID` — из словаря страницы рядом с существующими (`:63–69`); `ChecklistEditor` получает
  read-only.
- `src/features/edit-checklist/model/checklistActionState.ts` — **правится только словарём** (одна строка
  причины коллизии), `canRunChecklistAction` уже опирается на модель.
- Тесты: `src/shared/lib/content/tail/__tests__/incoming.test.ts` (+три отказа и «ноль строк»),
  `src/entities/note/model/__tests__/{noteSession,checklistEditorState}.test.ts`,
  `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/contract/yjsSchemaFixtures.test.ts`
  (+ трасса дубликата на входящем пути).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/content/tail/incoming.ts:202–232` — проверяются только применимость (`measureDocumentWithUpdate`)
  и размер; `readChecklistItems`/`readDocumentShape` на входящем пути не вызываются ни разу.
- `src/shared/lib/content/tail/incoming.ts:234–272` — после проверок сразу `appendUpdate` и `Y.applyUpdate`;
  апдейт с дубликатом `id` пройдёт обе.
- `src/shared/lib/content/tail/incoming.ts:102–118` — `ReceiveRemoteUpdateResult` знает три исхода
  (`applied`, `quarantined`, `rejected: DOCUMENT_TOO_LARGE`); отказа по форме документа нет.
- `src/entities/note/model/noteSession.ts:971–987` — `onUpdate` читает только `readDocumentLimit(result)`;
  поля коллизии и его публикации нет.
- `src/entities/note/model/noteSession.ts:321–416` — в `NoteSessionView` нет ни `checklistCollisionCode`, ни
  иного признака отвергнутого апдейта.
- `src/entities/note/model/checklistEditorState.ts:232–296` — режимы `unavailable`/`refused` относятся к
  **чтению** документа; состояния «входящий отвергнут, документ валиден, но правка приостановлена» нет.
- `src/pages/note-view/ui/NoteViewPage.tsx:63–69` — словарь `CHECKLIST_ACTION_TEST_IDS` не содержит
  `note-view-checklist-collision`; полосы коллизии нет.
- `src/test/contract/yjsSchemaFixtures.test.ts:223–251` — трасса дубликата исполняется на **чтении**; на
  входящем пути (`receiveRemoteUpdate`) — ни разу.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/tail
npx vitest run src/entities/note/model
npx vitest run src/pages/note-view
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Отказ без записи и без применения (AC1–AC3):

```text
npx vitest run src/shared/lib/content/tail/__tests__/incoming.test.ts --reporter=verbose
Select-String -Path src\shared\lib\content\tail\incoming.ts -Pattern "appendUpdate|applyUpdate|schedule"
Get-ChildItem -Recurse src\shared\lib\content -Include *.ts | Select-String -Pattern "CHECKLIST_DUPLICATE_ITEM_ID"
```

Вторая команда — порядок трёх вызовов; проверка формы обязана стоять **до** первого из них (утверждается
тестом на счётчики, а не глазами). Третья — только существующий словарь читателя и дверь.

Коллизия и причина на экране (AC4–AC6):

```text
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts --reporter=verbose
npx vitest run src/pages/note-view/model/__tests__/noteViewState.test.ts --reporter=verbose
Get-ChildItem -Recurse src\pages\note-view -Include *.tsx,*.ts | Select-String -Pattern "note-view-checklist-collision|checklistCollisionCode"
```

Третья команда обязана найти объявление `testID` в словаре страницы и чтение поля — не литерал в разметке.

Границы и conformance (AC7):

```text
npx vitest run src/test/contract/yjsSchemaFixtures.test.ts --reporter=verbose
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

Две последние — пустые; схема остаётся v7, `SESSION_SCOPED_TABLES` — те же восемь (полный прогон
`migrations.test.ts`/`testInfrastructure.test.ts` зелёный).

## Вне объёма

Сквозной двухклиентный сценарий, `[E10]` и отчёт (S6), conformance-стражи эпика (S5), слияние порядка вместо
отказа (вариант B/Q2), серверная валидация и серверная чистка `Y.Doc`, awareness-UI. Новые зависимости,
рендерер, правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, миграции и таблицы.
«Починка» документа (удаление лишнего пункта, переписывание `id`) — прямо запрещена.

Долги, которые эта стори **не** закрывает и не прячет: расхождение документов после отказа (каждый остаётся
при своём порядке) — следствие варианта A, а не недоделка; вариант B, Q2, awareness-UI, создание
`CHECKLIST`-заметки из UI, долги E4, Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4
против 24.x спины.

## Ссылки на AD

- **AD-5**/**AD-34** — durable before apply: сначала строка, потом применение; отказ не оставляет строки, а
  значит не оставляет и «полуприменения».
- **AD-27** — владелец документа — контентный слой: решение об отказе принимает он, сессия только публикует
  исход.
- **AD-35** — generation и карантин: отказ по форме — не карантин; чужая generation по-прежнему карантинится.
- **AD-38** — типизированные коды: `CHECKLIST_DUPLICATE_ITEM_ID`, `CHECKLIST_UNSUPPORTED_ITEM`,
  `CHECKLIST_UNSUPPORTED_TEXT`.
- **AD-43** — документ не «чинится»: отказ оставляет байты прежними, чтение и запись не исправляют чужую
  форму.
- **AD-44** — conformance: трасса дубликата `id` исполняется на входящем пути, а не только на чтении.

## Задачи (чеклист)

- [x] `incoming.ts`: проверка формы на копии до `appendUpdate`; исход `rejected` с кодом; без карантина, без
      `Y.applyUpdate`, без `titleWriter.schedule`.
- [x] `ReceiveRemoteUpdateResult`: расширение без ломки `DOCUMENT_TOO_LARGE`.
- [x] `noteSession.ts`: `checklistCollisionCode` в снимке, публикация при отказе, снятие по пустому awareness
      и по чистому апдейту, отказ локальных правок при коллизии.
- [x] `checklistEditorState.ts`: read-only при коллизии, строки видимы.
- [x] `noteViewState.ts` + `NoteViewPage.tsx`: причина и `testID note-view-checklist-collision` из словаря.
- [x] `checklistActionState.ts`: строка причины коллизии (словарь) — **отклонение**: не потребовалась. Текст
      причины живёт одним словарём в `noteViewState.ts`, а срез действий и так читает модель; вторая строка про
      то же состояние была бы вторым текстом (AC4). Причина — в отчёте и в `## Review Triage Log` спеки.
- [x] Тесты: три отказа без строки и без изменения байтов; чистый апдейт; коллизия → read-only; снятие при
      `checklistPeers = 0`; локальная правка при коллизии.
- [x] `yjsSchemaFixtures.test.ts`: трасса дубликата исполняется на входящем пути.
- [x] Гейты 0; границы без diff; без контента в логах. Коммит `feat(E10-S4): …`.

## Отчёт по сборке

Сделано: входящий апдейт проверяется на **форме документа** до записи в `yjs_updates` и до применения —
типизированный `rejected` с `reason: 'DOCUMENT_SCHEMA_INVALID'` и кодом из существующего словаря читателя
(`CHECKLIST_DUPLICATE_ITEM_ID` / `CHECKLIST_UNSUPPORTED_ITEM` / `CHECKLIST_UNSUPPORTED_TEXT`; контрактный
`DOCUMENT_SCHEMA_INVALID` — для того, что читатель не может прочитать вовсе). Сессия публикует код коллизии
(`NoteSessionView.checklistCollisionCode`), модель чек-листа становится read-only с видимыми строками, порт правок
отвечает кодом коллизии до двери; коллизия снимается пустым awareness, чистым входящим апдейтом или закрытием
сессии. Документ не «чинится» (AD-43): байты, снапшот и заголовок прежние.

**Что изменено по файлам.** `document/measure.ts` — копия документа с апдейтом вынесена в
`copyDocumentWithUpdate`, её размер — в `measureDocumentCopy`; `measureDocumentWithUpdate` переписан через них, так
что размер и форма считаются по одной копии (полное кодирование на кадр осталось одно, `tail/outgoing.ts` не
тронут). `tail/incoming.ts` — новая ветка результата и проверка формы между размером и записью. `noteSession.ts` —
поле снимка, чтение исхода, два сигнальных пути снятия, отказ порта. `useChecklistEditor.ts` — проводка
`collisionCode`. `checklistEditorState.ts` — `editable` и все `can*` умножаются на отсутствие коллизии. 
`noteViewState.ts` — словарь `CHECKLIST_COLLISION_TEXTS` (`describeChecklistCollision`: один код + fallback) и поле
`checklistCollisionText`. `NoteViewPage.tsx` — `testID note-view-checklist-collision` в словаре страницы, полоса
из решения.

**Переписанные старые ожидания (все, с причиной).**
1. `src/test/__tests__/collaborationPolicy.test.ts` — `canMoveUp: editability.editable && noPeers` →
   `canMoveUp: editable && noPeers`: выражение теперь читает локальное `editable` (схема ∧ нет коллизии). Иначе
   страж запрещал бы единственный правильный вид проверки; поведение без коллизии прежнее и закреплено тестами
   модели.
2. Дополнены **литералы** (не ожидания): `collisionCode: null` в `editorState()` (`checklistActionState.test.ts`) и
   `checklistCollisionCode: null` в `input()` (`noteViewState.test.ts`) — в состоянии экрана и во входе вида
   появились обязательные поля.
3. Остальные ожидания E1–E9 не менялись: карантин, `DOCUMENT_TOO_LARGE`, порядок «строка → документ», модель и
   экран зелёные.

**Гейты (2026-11-17, все exit 0).** `npx tsc --noEmit` — 0. `npx oxlint` — 0 предупреждений, 0 ошибок (587
файлов). `npx steiger ./src` — «No problems found!». `npx vitest run` и `npm run ci` — 234 файла / 3238 тестов
(baseline E10-S3: 234 / 3210; +28 тестов, новых файлов нет). Точечные: `tail` 8/60, `entities/note/model` 21/309,
`pages/note-view` 2/44, `features/edit-checklist` 1/22, `test/contract` 6/51, `test/__tests__` 21/277. Границы
(`contracts`, спина, `transport.ts`, `src/protocol`, `package.json`, `editor-web`, `scripts`,
`tail/outgoing.ts`) — без diff; схема v7, восемь таблиц, миграций нет. Evidence —
`evidence/E10-S4-gates.txt`; спека — `spec-e10-s4-incoming-duplicate-refusal-and-read-only.md`.

**Отклонения.**
1. Теста `tail/__tests__/incoming.test.ts`, который называет стори, в репозитории нет: входящий путь живёт в
   `quarantine.test.ts` — туда добавлена группа «форма документа» (+5 тестов).
2. `checklistActionState.ts` не менялся: текст причины — в `noteViewState.ts` (рядом с остальными текстами
   экрана), потому что импорт `@/features/edit-checklist` из модели экрана тянет `react-native` через публичный API
   среза и ломает тест модели (`Flow is not supported`); вторая строка про то же состояние была бы вторым текстом
   (AC4). Срез действий и так читает модель: `canRunChecklistAction` и `checklistReorderReason` не менялись.
3. `document/measure.ts` (не в списке «Файлы/пути») правится минимально: иначе копия документа делалась бы
   дважды на каждый входящий кадр. Второй реализации измерения не появилось — наоборот, осталась одна.
4. `NoteSessionView.checklistCollisionCode` типизирован юнионом словаря (`ChecklistErrorCode |
   'DOCUMENT_SCHEMA_INVALID'`), а не `string`: это подтип `string`, и он позволяет отказать порту без приведения.
5. Строка матрицы `BAD_ROOT` уточнена по факту: апдейт с корнем `items` не того типа попадает в копию как
   декодированный корень, и читатель даёт `CHECKLIST_UNSUPPORTED_ITEM` (не `DOCUMENT_SCHEMA_INVALID`).
6. Статический страж и словарь экрана: код `'CHECKLIST_DUPLICATE_ITEM_ID'` продублирован в модели экрана
   литералом (страница не импортирует `shared/lib`, AD-50); связка закреплена тестом
   `collaborationPolicy.test.ts`, который сравнивает текст с `CHECKLIST_ERROR_CODES.duplicateItemId`.

**Ответы на прямые вопросы.**
(а) Может ли документ с дубликатом `id` появиться через наш путь? — Да, чужие байты приходят такими, какими их
отправил второй клиент: слияние двух перестановок одного пункта даёт два живых пункта с одним `id` (S1 это
доказал). Через **наш** путь такой документ не появляется и не меняется: входящий апдейт отвергается целиком до
записи и до применения — ни `yjs_updates`, ни карантина, ни байта изменения, ни пересчёта заголовка, а на экране
read-only с причиной; локальные правки при этом не применяются и не создают «ошибку второго рода».
(б) Пишется ли awareness куда-либо в базу и логируется ли контент? — Нет: поле коллизии эфемерно (в SQLite и
миграциях нет `checklistCollision`/`checklistCollisionCode` — страж), в изменённых файлах нет ни одного
`console.`; в evidence — только коды, счётчики и размеры. Awareness остаётся сигналом сокета (E10-S2), в базу не
попадает.
(в) Не появился ли UI присутствия? — Нет: ни аватаров, ни курсоров, ни списка «кто здесь», ни нового экрана или
маршрута. Появилась одна полоса причины с `testID note-view-checklist-collision` внутри существующего экрана
чек-листа.
(г) Не изменились ли порядок сессии, число push/pull и `tail/outgoing.ts`? — Нет: `sync/` и `tail/outgoing.ts`
без diff, порядок AD-30 не переставлялся, компакция по DV не тронута, durable-before-send прежний.

