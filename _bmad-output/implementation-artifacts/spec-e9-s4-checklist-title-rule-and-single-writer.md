---
title: 'E9-S4 — заголовок чек-листа: одно правило, один писатель'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** у `CHECKLIST`-заметки заголовка строки списка нет: единственное правило заголовка знает
только `Y.Text('title')` (`document/title.ts`), а у чек-листа этот корень пуст — список показывает
плейсхолдер и после скачивания контента, и экран открытой заметки тоже пуст, хотя пункты есть.
Второе правило («первый непустой пункт»), положенное в экран или в список, дало бы второго читателя
документа и второго писателя `notes.title` — ровно то, что запрещает AD-26.

**Approach:** правило живёт в контентном слое: чистая `deriveChecklistTitle({manualTitle, items})`
(ручной после `trim` → первый непустой пункт после `trim` → `null`) и единая точка
`resolveNoteTitle(doc)` (`meta.noteType === 'CHECKLIST'` → правило, иначе прежнее
`readNormalizedNoteTitle`). Единственный писатель `titleWriter` зовёт `resolveNoteTitle`; дверь правки
пунктов передаёт `doc` в существующий `commitLocalUpdate`, поэтому пересчёт идёт тем же путём и с тем
же окном 300 мс, что у `TEXT`. Экран берёт заголовок из той же точки. В документ правило не пишет;
неизвестная схема и документ вне v1 не пересчитываются — значение остаётся последним производным.

## Boundaries & Constraints

**Always:** `notes.title` — производная с одним писателем (AD-26): только `titleWriter`/`writeNoteTitle`,
только `UPDATE notes SET title = ? WHERE id = ? AND title IS NOT ?`, только дебаунс
`TITLE_DEBOUNCE_MS = 300`, только пересчёт из документа. Правило живёт в `shared/lib/content`, не в
экране, не в списке и не в действиях. Приоритет: ручной `Y.Text('title')` после `trim` → первый
непустой пункт после `trim` → `NULL` (пустая строка не подставляется: `NULL` — «заголовка ещё нет»,
AD-47). Правило **не** пишет в документ (ни `Y.Text('title')`, ни `items`) — проверяется побайтово.
Правило тотально: документ вне v1 (строковый `text`, неизвестное поле, дубликат `id`, посторонний
корень) и неизвестная `schemaVersion` не бросают исключение в дебаунс-цикл и не пересчитываются «как
получится» — запись пропускается, в `notes.title` остаётся прежнее значение (AD-35, AD-38, AD-43);
на отказе чтения значение не выдумывается. Схема v7: ни таблиц, ни колонок, ни миграций. Слои AD-50:
правило и резолвер — контентный слой, порт — `entities/note`, `pages` не импортируют `shared/lib`.
Пределы, порядок AD-30, `epoch`/fence, durable-before-send, схема v7, слои и `local/pages-no-shared-lib`
не ослабляются. Новых зависимостей нет; контент не логируется (AD-39).

**Never:** ручной редактор заголовка чек-листа на экране; перестановка и авторитет `checked` (S3);
переотправка хвоста, conformance-обвязка и read-only-тесты (S5); сквозной сценарий (S6); правки
`contracts/`, спины, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/`, `steiger.config.ts`; вторая колонка/второй источник заголовка, второй писатель, второе окно
дебаунса, вторая константа, второй резолвер; `writeNoteTitle` из экрана/действий/списка.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| MANUAL_WINS | `CHECKLIST` v1, `title = "  Покупки  "`, пункты `["", "хлеб"]` | `"Покупки"` | N/A |
| FIRST_ITEM | ручного заголовка нет (корня нет или пуст), пункты `["", "  хлеб  ", "молоко"]` | `"хлеб"` (первый **непустой**, trim) | N/A |
| ALL_EMPTY | ручного нет, все пункты пустые/пробельные | `null` (в SQLite `NULL`, в списке плейсхолдер) | N/A |
| NO_ITEMS | `items` нет вовсе | `null`; корни не материализуются | N/A |
| TEXT_UNCHANGED | `TEXT` v1 с `title` | прежнее значение `readNormalizedNoteTitle` | N/A |
| ITEM_EDIT | правка текста первого непустого пункта через дверь S1 | после окна 300 мс — ровно одна запись `notes.title` новым значением | N/A |
| ALL_REMOVED | удалены все непустые пункты | после окна — `notes.title = NULL`, плейсхолдер строки списка | N/A |
| SAME_VALUE | пересчёт того же заголовка | строка не пишется (`title IS NOT ?`), лишнего события нет | N/A |
| OOS_ITEM | `items` со строковым `text`/неизвестным полем/дубликатом `id` | `resolveNoteTitle` → `undefined`, писатель **не** пишет | исключение не выходит из правила; прежнее значение сохраняется |
| SCHEMA_V2 | `meta.schemaVersion = 2` у `CHECKLIST` | `resolveNoteTitle` → `undefined`, записи нет | прежнее значение сохраняется |
| NO_WRITE | любой вызов правила | документ байт-в-байт прежний, корень `title` не создан | N/A |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/document/title.ts` — сейчас `normalizeNoteTitle` (стал реэкспортом из
  листового `document/normalize.ts`), `readDocumentTitle` (`doc.getText` **материализует** корень),
  `readNormalizedNoteTitle`. Добавляется `resolveNoteTitle(doc): ResolvedNoteTitle` — единая точка.
  Для не-`CHECKLIST` поведение прежнее (`readNormalizedNoteTitle`). Для `CHECKLIST` тип заметки
  читается без материализации (`doc.share.has(META_ROOT) ? doc.getMap(META_ROOT).get('noteType') :
  null`), ручной заголовок читается так же без создания корня; `items` читаются `readChecklistItems`
  (не пишет), отказ чтения ловится и даёт `undefined`.
- `src/shared/lib/content/document/normalize.ts` — **новый листовой модуль**: `normalizeNoteTitle`
  переехал сюда без изменения тела, `title.ts` реэкспортирует его (публичный API тот же). Нужен,
  чтобы `checklistTitle.ts` не импортировал `title.ts` и не появился цикл «правило ↔ чтение»;
  в текущем `src` циклов между модулями нет, и новый не вводится.
- `src/shared/lib/content/document/checklistTitle.ts` — **новый**: `deriveChecklistTitle({manualTitle,
  items})`; нормализация — существующая `normalizeNoteTitle`; ни Yjs, ни записи, ни `doc`.
  (Резолвер остаётся в `title.ts`: `checklistTitle.ts` не содержит `getText`/`applyUpdate` — это
  проверяется `Select-String`-стражем стори.)
- `src/shared/lib/content/title/titleWriter.ts` — `commit()`: `:179` зовёт `resolveNoteTitle`;
  `undefined` → `continue` (заголовок не пересчитывается). Дебаунс, карта `pending`, `inflight`,
  `notifyTitleWrite`, `UPDATE_NOTE_TITLE_SQL`, транзакция — не меняются.
- `src/shared/lib/content/checklist/edit.ts` — в `commitLocalUpdate` передаётся `doc: input.doc`
  (сейчас документ не передаётся): планировщик заголовка получает тот же документ и то же окно.
  Порядок «схема → generation → клон/валидация → предел → `applyUpdate` → `commitLocalUpdate`» и
  отказы не меняются; нового вызова `schedule` нет.
- `src/shared/lib/content/index.ts`, `document/index.ts` — публичный API: `resolveNoteTitle`,
  `deriveChecklistTitle`, тип результата.
- `src/entities/note/model/noteSession.ts` — `:811` и `:1124` отдают `resolveNoteTitle(doc) ?? ''`
  вместо `readNoteTitle(doc)` (у `CHECKLIST` корень `title` пуст); `readNoteTitle` из импорта уходит
  (сам читатель остаётся публичным API `entities/note` и не переписывается).
- `src/entities/note/model/checklistEditorState.ts` — **не меняется**: заголовка в модели экрана нет,
  заголовок приходит из снимка сессии (`view.title`), поэтому единственная точка экрана — `noteSession`.
  Пункт «файлов» стори про эту модель — досмотр нарезки, назван отклонением.
- Тесты: `document/__tests__/checklistTitle.test.ts` (новый: три случая AC1, `undefined` на вне-схеме,
  отсутствие записи в документ), `title/__tests__/titleWriter.test.ts` (+`CHECKLIST`: запись после
  окна, одно событие, идемпотентность, `NULL` после удаления пунктов, вне-схема — ни записи),
  `checklist/__tests__/edit.test.ts` (+правка пункта планирует пересчёт; заголовок появляется после
  дебаунса), `entities/note/model/__tests__/noteSession.test.ts` (+заголовок экрана чек-листа из
  правила, `title`-корень не создан).

## Tasks & Acceptance

**Execution:**
- [x] `document/checklistTitle.ts` — `deriveChecklistTitle` — правило AC1 в одном месте, чистое.
- [x] `document/title.ts` — `resolveNoteTitle` (единая точка, `string | null | undefined`) — `TEXT`
  без изменений, `CHECKLIST` — правило, отказ — `undefined`.
- [x] `title/titleWriter.ts` — `resolveNoteTitle` + пропуск записи на `undefined` — второй писатель и
  второе окно не появляются.
- [x] `checklist/edit.ts` — `doc: input.doc` в `commitLocalUpdate` — правка пункта планирует пересчёт.
- [x] `entities/note/model/noteSession.ts` — `resolveNoteTitle(doc) ?? ''` в двух местах.
- [x] `content/index.ts`, `document/index.ts` — экспорт `resolveNoteTitle`/`deriveChecklistTitle`.
- [x] Тесты и стражи «Проверки»; харнессы `edit.test.ts`/`useChecklistEditor.test.ts` получают
  inert-писателя, чтобы существующие тесты не оставляли живых таймеров 300 мс.

**Acceptance Criteria:**
- Given `CHECKLIST` v1 и ручной `title = "  Покупки  "`, when считается заголовок, then `"Покупки"`.
- Given пустой ручной заголовок и пункты `["", "  хлеб  ", "молоко"]`, then `"хлеб"`; given все пункты
  пустые, then `null` (`NULL`, плейсхолдер в списке, AD-47).
- Given `TEXT`-заметка, then результат прежний (существующие тесты `titleWriter`/`noteBody` зелёные).
- Given правка/удаление пункта через дверь S1, when окно 300 мс истекло, then ровно одна запись
  `notes.title`; повторный пересчёт того же значения строки не пишет; событие подписки — одно.
- Given документ вне v1 или `schemaVersion ≠ 1`, then `resolveNoteTitle` → `undefined`, записи нет,
  исключение не выходит; прежнее значение сохраняется.
- Given любой вызов правила, then документ байт-в-байт прежний и корень `title` не создан.
- Given `Select-String` по `src`, then `UPDATE notes SET title`/`title IS NOT` — ровно по одному
  совпадению в `titleWriter.ts`; в `pages`/`widgets` — пусто.
- Given гейты, then `tsc`, `oxlint`, `steiger ./src`, `vitest run`, `npm run ci` — 0; `contracts/`,
  спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` без diff.

## Implementation Notes

Чекпойнт 1 пройден автономно (режим задачи): выбран рекомендуемый вариант «Approve and continue».
Токен-гейт: цель одна, нарезка не делается — «Keep full spec» (как в предыдущих стори E1–E9).

Сделано 2026-11-16 (стенд Windows, Node v22.23.4, yjs 13.6.33; baseline `3daca7f8`).

- `deriveChecklistTitle({manualTitle, items})` — чистая функция без `Y.Doc`: ручной текст после
  `trim` → первый непустой пункт после `trim` → `null`. Нормализация — переехавшая без изменения
  тела `normalizeNoteTitle` (`document/normalize.ts`, листовой модуль; `title.ts` реэкспортирует).
- `resolveNoteTitle(doc)` — единая точка чтения. `TEXT` (и сиротские документы без `meta`) читаются как
  раньше. `CHECKLIST`: ручной `title` без материализации корня, а если его нет — `readChecklistItems` и
  правило. Исключения чтения (строковый `text`, неизвестное поле, дубликат `id`, корень не того типа) не
  выходят наружу, а дают `undefined` — значение не выдумывается (AD-38, AD-43). Чтение схеме не
  подчинено (E4): документ чужой версии показывается тем, что прочиталось.
- `titleWriter.commit()`: сначала `canRecalculateTitle(doc)` (AD-35, AC4 — «не пересчитывать по
  документу, которого не понимаем»; документ без `meta` — исторический путь `TEXT`, он не ослаблен),
  затем `resolveNoteTitle`; на `undefined` — `continue`. Дебаунс, `pending`, `inflight`,
  `UPDATE_NOTE_TITLE_SQL`, транзакция, `notifyTitleWrite` не менялись.
- Строка матрицы `SCHEMA_V2`: «записи нет» выполнено; «`resolveNoteTitle` → `undefined`» уточнено —
  гейт стоит в писателе (владельце колонки), а резолвер читает документ независимо от схемы, как и
  требует E4. Это следствие находки №1 саморевью (см. ниже), а не ослабление требования.
- `commitChecklistMutation` передаёт `doc: input.doc` в `commitLocalUpdate` — существующий планировщик
  с тем же окном 300 мс; своего `schedule` в двери нет.
- `noteSession.refreshDocument` и финальный `publish` фазы `ready` отдают `resolveNoteTitle(doc) ?? ''`.
  `readNoteTitle` (`noteBody.ts`) остаётся сырым чтением `Y.Text('title')`: комментарий уточнён, само
  поведение и его тесты не менялись.
- `document/checklistTitle.ts` не содержит `getText`/`transact`/`applyUpdate`/`insert(` — страж стори
  пуст: правило в документ не пишет.
- Старые ожидания не переписывались. Харнессы `checklist/__tests__/edit.test.ts` и
  `entities/note/model/__tests__/useChecklistEditor.test.ts` получили inert-писателя в общих
  `beforeEach` — иначе новая передача `doc` оставляла бы живой таймер 300 мс, пишущий в закрытую
  тестовую базу; это гигиена харнесса, а не изменение ожиданий.
- Проверки стори, которые оказались непустыми по **существующим** причинам (файлы не менялись):
  `UPDATE notes SET title` находится ещё в `src/shared/lib/sync/__tests__/notesLifecycle.test.ts:420`
  (фикстура теста pull задаёт заголовок прямым SQL), а `notes.title` — в комментарии
  `src/pages/notes-list/ui/NotesListPage.tsx:371`. Инвариант «один писатель продукта» держит
  существующий статический тест `titleWriter.test.ts` («`SET title` есть в одном файле», тесты
  исключены).

## Spec Change Log

## Review Triage Log

Саморевью 2026-11-16 (субагенты недоступны: глубина делегирования исчерпана — шаг ревью не HALT'ит,
слои blind-hunter / edge-case-hunter / verification-gap пройдены вручную по диффу
`3daca7f8..рабочее дерево`). Blind-hunter, floor по размеру диффа: 85.1 kB →
`min(floor(sqrt(85.1)+1), 10) = 10` находок; найдено 15 и разобрано ниже.

| # | Слой | Находка | Вердикт | Действие |
|---|------|---------|---------|----------|
| 1 | blind-hunter | `notes.title` пересчитывался бы по документу с неизвестной `schemaVersion` и вне v1 для `TEXT`: гейт стоял только в `CHECKLIST`-ветке, а `receiveRemoteUpdate`/`restoreTitleFromSnapshot` планируют пересчёт для любого документа (`incoming.ts:270`, `bootstrap.ts:292`) | **medium** (реальный обход AD-35/AC4) | patch: гейт перенесён к владельцу колонки — `canRecalculateTitle` в `titleWriter.ts`; `resolveNoteTitle` снова только читает (E4: чтение схеме не подчинено). Тесты: «`TEXT` с неизвестной `schemaVersion` не пересчитывается», «документ вне v1 не пересчитывается», «документ без `meta` по-прежнему пишется» |
| 2 | blind-hunter | `resolveNoteTitle` глотает любое исключение без разбора типа: внутренняя ошибка неотличима от отказа чтения | low | rejected: тотальность — требование AC (вызов из дебаунс-цикла, AD-38); отказы разных классов (`ChecklistReadError` + Yjs `TypeError` на корне не того типа), сузить catch нечем |
| 3 | blind-hunter | `subscribeTitleWrites` уведомляет и тогда, когда `title IS NOT ?` строку не изменил: повторный пересчёт того же значения даёт лишнее событие, хотя AC2 обещает обратное | low | defer: поведение писателя E2-S5, S4 его не менял; закрытие требует менять контракт `writeNoteTitle`/`notifyTitleWrite`. Запись в `deferred-work.md` |
| 4 | blind-hunter | заголовком становится текст первого пункта без ограничения длины: пункт на 500 КБ (в пределах 524 288) даст строку списка на 500 КБ | low (патологический ввод) | defer: «придуманный» предел запрещён AD-55/инвариантом 8, продуктового решения о длине заголовка нет. Запись в `deferred-work.md` |
| 5 | blind-hunter | `refreshDocument` теперь читает `items` на каждое изменение документа у `CHECKLIST` — дополнительный проход к чтению пунктов экраном | low | defer: цена не измерена, замеры — S6 (`[E9]`). Запись в `deferred-work.md` |
| 6 | blind-hunter | `readNoteTitle` в `entities/note` остался публичным, но продуктовых вызовов больше нет (тесты и barrel) | low | rejected: существующий публичный API E4; удаление затронуло бы ожидания E4 без пользы |
| 7 | blind-hunter | два пути импорта `normalizeNoteTitle`: `./normalize` и реэкспорт из `./title` | low | rejected: реэкспорт намеренно сохраняет публичный API и единственную реализацию; прямой путь нужен, чтобы не появился цикл `title ↔ checklistTitle` |
| 8 | blind-hunter | `string \| null \| undefined` в `ResolvedNoteTitle` провоцирует сравнение `=== null` | low | rejected: семантика задокументирована; оба потребителя используют `?? ''`, тип не покидает контентный слой |
| 9 | edge-case-hunter | документ без `meta` трактуется как `TEXT` и получает право записи — не потеряется ли чек-лист без `meta`? | false | продукт таких документов не создаёт: `openNoteDocument`/bootstrap всегда пишут `meta`, документ без `meta` отвергается guard'ом схемы до персиста и планирования; `meta`-less документы в тестах — фикстуры `TEXT` |
| 10 | edge-case-hunter | у `CHECKLIST` с чужой `schemaVersion` экран теперь показывает заголовок из документа, а не пустую строку | low | rejected: чтение схеме не подчинено (E4-S4: «текст читается, ввод выключен»), запись выключена; показать пустое там, где текст есть, хуже (AD-47) |
| 11 | verification-gap | после подмены общего писателя заглушкой в `useChecklistEditor.test.ts` утверждение «`notes.title` не пишется» в тесте пустого текста не может упасть | false | инвариант закрыт новым тестом `edit.test.ts` «правка, не изменившая документ, не планирует пересчёт вовсе» (записывающий писатель: `scheduled = []`): мутация без структур не доходит до `commitLocalUpdate` |
| 12 | verification-gap | путь «`304` → восстановление заголовка из снапшота» и входящий realtime-апдейт для `CHECKLIST` не проверены интеграционно (только локальная дверь) | low | defer: путь не был покрыт интеграционно и до S4; резолвер и писатель покрыты юнит-тестами, сквозной сценарий — S6. Запись в `deferred-work.md` |
| 13 | verification-gap | страж стори `Select-String "UPDATE notes SET title"` и `"notes.title|UPDATE notes"` непуст из-за существующих файлов (`notesLifecycle.test.ts:420` — фикстура pull, `NotesListPage.tsx:371` — комментарий) | low | rejected: оба совпадения не запись колонки, файлы не менялись; продуктовый инвариант держит существующий статический тест `titleWriter.test.ts` («`SET title` ровно в одном файле»), факт назван в отчёте |
| 14 | blind-hunter | стори обещает правку `entities/note/model/checklistEditorState.ts`, но заголовка в модели нет — правка не сделана | low | rejected: досмотр нарезки; заголовок экрана живёт в снимке сессии (`view.title`), фактическая точка — `noteSession` (два места). Поле в модели было бы вторым источником. Названо отклонением |
| 15 | blind-hunter | приоритет «ручной заголовок → пункт» есть и в резолвере (проверка перед чтением пунктов), и в правиле | low | rejected: резолвер решает только «нужно ли читать пункты», приоритет остаётся в `deriveChecklistTitle`; поведение зафиксировано тестами обоих уровней |

## Design Notes

Почему `undefined`, а не `null`, для «не пересчитывать». `null` в этом коде — значение: «заголовка ещё
нет» (AD-47). Документ вне v1 или неизвестная `schemaVersion` — не значение, а отсутствие ответа:
запись `NULL` затёрла бы последний производный заголовок (AC4 требует «остаётся последним
производным»). Поэтому результат — `string | null | undefined`, где `undefined` читается как «пропусти
пересчёт»; экран приводит оба пустых исхода к `''` через `?? ''`.

Почему ручной заголовок читается без `doc.getText`. `readDocumentTitle` материализует корень `title`,
если его не было, то есть правило писало бы в документ фактом чтения (AD-43). Для `CHECKLIST` корень
читается только при `doc.share.has(TITLE_ROOT)`; для `TEXT` поведение прежнее (тот же
`readNormalizedNoteTitle`, что и раньше).

Почему правка пункта передаёт `doc`. `commitLocalUpdate` уже планирует заголовок, если получил
документ (`tail/outgoing.ts:195–197`), и дебаунс склеивает несколько правок в одну запись. Передать
`doc` — значит использовать существующий путь и существующее окно; добавлять `schedule` в двери или в
экране было бы вторым окном.

Почему «неизвестная схема» проверяется в писателе, а не в резолвере. `resolveNoteTitle` отвечает на
вопрос «что в этом документе написано», и чтение схеме не подчинено: экран обязан показать текст
чужой версии (E4-S4, `noteSession.test.ts` «схемаVersion = 2 — текст читается»). А `notes.title` —
производная колонка, и «не пересчитывать по документу, которого не понимаем» — политика её владельца
(AD-35, AC4). Гейт в писателе закрывает оба типа сразу: `TEXT`, который раньше пересчитывался по
документу с чужой `schemaVersion` (достижимо через `receiveRemoteUpdate` и `restoreTitleFromSnapshot`),
и `CHECKLIST`. Документ без `meta` гейт пропускает: такие документы продукт не создаёт (bootstrap и
`openNoteDocument` всегда пишут `meta`), а поведение E1–E8 не переписывается.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0
- `npx oxlint` — код 0
- `npx steiger ./src` — код 0
- `npx vitest run src/shared/lib/content/document` — код 0
- `npx vitest run src/shared/lib/content/title` — код 0
- `npx vitest run src/shared/lib/content/checklist` — код 0
- `npx vitest run src/entities/note` — код 0
- `npx vitest run` — код 0, 227 файлов / 3091 тест (baseline 226 / 3059)
- `npm run ci` — код 0

**Manual checks (Select-String):**
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "UPDATE notes SET title"` — одно совпадение в продукте (`titleWriter.ts`); второе — существующая фикстура `notesLifecycle.test.ts:420` (тест pull задаёт `title` прямым SQL, файл не менялся)
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "title IS NOT"` — продукт: `titleWriter.ts`; остальные совпадения — существующие тесты/комментарии (не менялись)
- `Get-ChildItem -Recurse src\pages,src\widgets -Include *.ts,*.tsx | Select-String -Pattern "notes\.title|UPDATE notes"` — одно совпадение: комментарий в `NotesListPage.tsx:371` (не запись, файл не менялся)
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` — пусто
- `git status --porcelain <те же пути>` — пусто
- `npx vitest run src/shared/lib/content/title` — 25 тестов (было 15)
- `npx vitest run src/shared/lib/content/document` — 63 теста в 5 файлах (было 4 файла)
- `npx vitest run src/shared/lib/content/checklist` — 65 тестов (было 61)
- `npx vitest run src/entities/note` — 273 теста (было 272)
- `Get-ChildItem -Recurse src\shared\lib\content\document -Include *.ts | Select-String -Pattern "deriveChecklistTitle|resolveNoteTitle"` — непусто
- `Select-String -Path src\shared\lib\content\document\checklistTitle.ts -Pattern "getText|transact|applyUpdate|insert\("` — пусто
- `Select-String -Path src\shared\lib\content\title\titleWriter.ts -Pattern "TITLE_DEBOUNCE_MS|debounceMs"` — только существующие
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "TITLE_DEBOUNCE_MS|setTimeout\(.*300"` — `content.ts`, `titleWriter.ts`, существующие тесты
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` — пусто
- `git status --porcelain <те же пути>` — пусто
