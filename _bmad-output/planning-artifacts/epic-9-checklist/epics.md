---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
epic: 9
epic_id: E9
inputDocuments:
  - "_bmad-output/planning-artifacts/PRD.md"                                                                          # R6 (checklist), R7, R12, R13, R14, R15; поведение checklist было вне объёма E1
  - "_bmad-output/planning-artifacts/epics.md"                                                                        # продуктовая нарезка: FR6 назван и не нарезан; FR Coverage Map
  - "_bmad-output/planning-artifacts/epic-8-workspaces/epics.md"                                                      # раздел «Epics после E8»: checklist назван первым; инварианты и формат стори; Приложение B (долги)
  - "_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md"                                         # § 5 «Что эпик не доказывает» (R6, awareness, вариант B, Q2), § 6 «Открытые вопросы»
  - "_bmad-output/planning-artifacts/epic-7-schedules/epics.md"                                                       # что закрыто E7: occurrence, checklist_state как overlay, AD-49, авторитет checked, Приложение B
  - "_bmad-output/planning-artifacts/epic-4-editor/epics.md"                                                          # редактор, схема v1, раздел «Epics после E4» (checklist после синхронизации; зависимость снята E7)
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"       # источник истины: AD-4, AD-5, AD-14, AD-20, AD-26, AD-30, AD-34, AD-35, AD-38, AD-39, AD-41, AD-43, AD-44, AD-45, AD-49, AD-50, AD-51, AD-55; Q1 (поправка к AD-34)
  - "contracts/releases/1.1.0/asyncapi.yaml"                                                                          # `x-notespaces-protocol.documentSchema.checklist` (root/items/fields/rule/recurringRule/validation), ProtocolError.code, лимиты
  - "contracts/releases/1.1.0/openapi.yaml"                                                                           # `SyncCommand`, `CreateNoteRequest.type`, `Occurrence.checklistState`, `OccurrenceMutableFields`, Problem.code (METADATA_CONFLICT, PAYLOAD_TOO_LARGE, VALIDATION_FAILED)
  - "contracts/fixtures.yaml"                                                                                         # `yjsSchema`: empty checklist document, duplicate checklist item id → DOCUMENT_SCHEMA_INVALID; фикстуры overlay
  - "contracts/releases/1.1.0/checksums.sha256"                                                                       # пин релиза: контракт не редактируется
  - "contracts/releases/1.1.0/sync-core.json"                                                                         # 524288 / 921600 — не меняются
  - "_bmad-output/implementation-artifacts/epic-7-schedules/stories/E7-S7-occurrence-skip-return-and-checklist-overlay-ui.md"  # overlay occurrence, авторитет checked, что уже реализовано и не должно быть сломано
  - "_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md"                                          # § 5 «что не доказывает», § 6 открытые вопросы
  - "_bmad-output/implementation-artifacts/measurements.md"                                                           # § [E6], § [E7], § [E8] — формат чисел; старые разделы не переписываются
  - "_bmad-output/implementation-artifacts/deferred-work.md"                                                          # долги E2–E8, которые эпик называет и не закрывает
  - "_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S1-workspace-list-create-and-roles.md"        # образец формата стори
  - "_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S7-end-to-end-workspace-scenario-measurements-and-report.md"  # образец приёмочной стори
  - "src/shared/lib/content/document/schema.ts"                                                                       # CHECKLIST_ROOT = 'items', DOCUMENT_SCHEMA_VERSION = 1, materializeDocumentRoots: `items` — Y.Array, о записи не сказано
  - "src/shared/lib/content/checklist/read.ts"                                                                        # readChecklistItems (:103), readChecklistItemsWithChecked (:124), текст читается только строкой (:170–174)
  - "src/shared/lib/content/document/{apply,open,measure,editability,title,create}.ts"                                # порядок guard'ов, измерение, гейт редактируемости, заголовок
  - "src/shared/lib/content/title/titleWriter.ts"                                                                     # единственный писатель notes.title, дебаунс TITLE_DEBOUNCE_MS
  - "src/shared/lib/content/tail/*"                                                                                   # durable-before-send, лимиты, компакция (не ослаблять)
  - "src/shared/lib/content/compaction/*"                                                                             # DV-критерий и DS-строка без acked (AD-34 + Q1)
  - "src/entities/note/model/noteSession.ts"                                                                          # локальный путь правки applyMirrorUpdate (:1044–1150), лимит, read-only по schemaVersion
  - "src/entities/note/model/editorBridge.ts"                                                                         # сегодня createEditorBridge(…, 'CHECKLIST') → null (закреплено тестом editorBridge.test.ts:112)
  - "src/entities/note/model/{useNoteContent,useOpenNote}.ts"                                                         # чтение контента и открытие заметки
  - "src/entities/occurrence/model/{occurrenceChecklist,occurrenceChecklistView}.ts"                                  # overlay и авторитет checked (AD-49), строки :207–260, порт чтения :319–345
  - "src/features/toggle-checklist-item/*"                                                                            # существующий тоггл overlay (не переписывается)
  - "src/pages/note-view/*"                                                                                           # экран заметки; сюда приходит чек-лист
  - "editor-web/src/schema.ts"                                                                                        # ProseMirror-схема только TEXT; чек-листом не расширяется
note: >
  Epic E9 нарезан по спине и контракту 1.1.0, без новых зависимостей и без правок `src/` в самой нарезке.
  Шесть стори: S1 — элемент `items` по контракту (`text` — `Y.Text`), строгий читатель и единственная дверь
  записи; S2 — экран чек-листа (добавить/править текст/удалить) без WebView; S3 — перестановка пунктов и
  `checked` с одним авторитетом AD-49; S4 — заголовок CHECKLIST (правило и единственный писатель AD-26);
  S5 — офлайн и доставка, предел, read-only, epoch/fence и conformance фикстур; S6 — сквозной сценарий,
  раздел `[E9]` в `measurements.md` и отчёт эпика. Расхождение приоритетов: spine → контракт 1.1.0 →
  этот эпик. UX-контракта нет, UX-DR не выводятся: экраны описаны состояниями и `testID`, а не макетами.
  Baseline нарезки — `272052c0`; рабочее дерево на входе было чистым (`git status --porcelain` пуст).
  Меню скилла на каждом шаге взято как C (автономный режим задачи). `customize.toml` скилла не содержит
  `workflow.md`, поэтому активация выполнена ровно как в SKILL.md: `resolve_customization.py --key workflow`
  вернул пустой блок (`activation_steps_prepend`/`activation_steps_append`/`persistent_facts` пусты,
  `on_complete` пуст), `resolve_config.py` дал `planning_artifacts = _bmad-output/planning-artifacts`;
  step-файлы 01→04 пройдены по порядку. Спина лежит по пути
  `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`
  (файла в корне нет и копия не создавалась).
---

# notespaces-app — Epic 9: чек-лист — пункты в документе, отметки по режиму

## Overview

Epic 1 закрыл офлайн-список, E2 — вход и проекцию, E3 — открытую заметку в реальном времени,
E3H — приёмку сессии, E4 — редактор `TEXT`, E5 — хвост с удалениями, E6 — намерение, сессию и доверие,
E7 — расписание и occurrence, E8 — workspace, участников и приглашения. После восьми эпиков клиент умеет
офлайн читать и писать **текстовую** заметку, довозить намерение до сервера байтами, показывать даты,
посчитанные сервером, и управлять областями. **Чек-лист при этом только читается:** пункты можно показать
и отметить для конкретной даты, но нельзя ни добавить, ни переименовать, ни удалить, ни переставить.

Сегодняшнее состояние проверено по коду, а не по описанию:

- `src/shared/lib/content/document/schema.ts:46` — `CHECKLIST_ROOT = 'items'`; `:119–121` корень
  проверяется **только на присутствие** (`doc.getArray(CHECKLIST_ROOT)`), и в шапке модуля ничего не
  сказано о форме элемента; `materializeDocumentRoots` (`:157–165`) создаёт `Y.Array`, но не пишет в него.
- `src/shared/lib/content/checklist/read.ts:11–12` — шапка говорит прямо: «Добавления, удаления и
  переименования пунктов здесь нет: R6 вне объёма, и записывать в `items` этот модуль не имеет права ни
  при каком исходе». `:170–174` — `text` читается **только строкой**:
  `typeof text === 'string' ? text : ''`. Значит, если пункт записан по контракту (`text` — `Y.Text`),
  текущий читатель молча вернёт **пустую строку** — ровно то, что запрещает решение 4 этой нарезки.
- `src/entities/note/model/noteSession.ts:991` — сессия создаётся как `noteType: 'TEXT'` и обновляется из
  проекции (`:790`); контент тела читается только для `TEXT` (`:563–567`), но документ, сокет и путь
  правки (`:1044–1150`) от типа не зависят. Гейт стоит в `resolveNoteEditability`
  (`document/editability.ts:62–72`): `CHECKLIST` → `NOTE_TYPE_UNSUPPORTED`, то есть правка чек-листа
  сегодня запрещена **до** применения, и это правильно для `TEXT`-редактора.
- `src/entities/note/model/editorBridge.ts:65–79` — `createEditorBridge` пропускает документ через тот же
  предикат, поэтому для `CHECKLIST` возвращает `null`; закреплено тестом `editorBridge.test.ts:112–117`.
- `src/shared/lib/content/document/measure.ts` и `tail/outgoing.ts:103–112` — измерение документа и предел
  `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288) уже реализованы **одним** путём; второго измерения и
  второй константы нет. `commitLocalUpdate` (`tail/outgoing.ts:157–200`) — durable-before-send: сначала
  строка `yjs_updates`, потом `send`.
- `src/features/toggle-checklist-item/model/toggleChecklistItemState.ts:127–180` — единственное место, где
  правило AD-49 выражено кодом: recurring → overlay, `ONE_TIME`/без расписания → документ (и там правка
  документа запрещена: «R6 вне объёма»). `occurrenceChecklist.ts:49–61` (`resolveChecklistAuthority`) и
  `occurrenceChecklistView.ts:319–345` — чтение overlay и выбор ридера по режиму.
- `src/shared/lib/content/title/titleWriter.ts:179` — заголовок считается **только** из
  `doc.getText('title')` (`readNormalizedNoteTitle`); правила «для чек-листа — первый непустой пункт» нет
  ни в одном файле, потому что CHECKLIST-правки не было.
- `src/shared/lib/content/checklist/read.ts:47–52` — словарь кодов уже есть: `CHECKLIST_UNSUPPORTED_ITEM`,
  `CHECKLIST_DUPLICATE_ITEM_ID`.
- `src/test/contract/yjsSchemaFixtures.test.ts:63–77` — контрактный тест пишет пункт **строкой**
  (`item.set('text', fields.text)`) и читает её; это закрепляет форму, которую контракт запрещает.
- `src/shared/lib/realtime/engine.ts:583–609` — после upgrade клиент отправляет **только** `sync-step-1`;
  `sendUpdate` (`:249`) отправляет отдельный локальный апдейт. Переотправки неподтверждённого хвоста нет
  (это названо в `deferred-work.md`, E5-S2): правка, сделанная без сети, остаётся `acked = 0` навсегда,
  пока не появится новый локальный апдейт при живом сокете.
- `src/shared/lib/storage/migrations/index.ts:39` — `LATEST_SCHEMA_VERSION` считается из `MIGRATIONS`;
  в каталоге девять файлов (`0001…0007` + `index.ts` + `migrate.ts`, плюс каталог `__tests__`), последняя
миграция — `0007_occurrences`.
  `SESSION_SCOPED_TABLES` — восемь таблиц (`src/shared/lib/session/wipe.ts:41–50`).

Из этого следуют три вещи, которые эпик обязан сделать одновременно и не по частям.

1. **Пункт — это `Y.Map` с `text: Y.Text`, а не строка.** Контракт
   (`asyncapi.yaml`, `x-notespaces-protocol.documentSchema.checklist.item`) задаёт ровно три поля:
   `id` (immutable ULID string), `text` (**`Y.Text`**), `checked` (boolean), и правило «Item IDs are never
   reused. Unknown fields are forbidden in schema v1». Поэтому путь записи обязан писать `Y.Text`, читатель
   обязан его читать, а строковый `text` — документ вне схемы, а не «почти то же самое». Сегодня читатель
   возвращает на такой документ **пустую строку** — это тихая потеря содержимого, и S1 её убирает:
   строковый `text` становится типизированным отказом, документ не «чинится» (AD-38, AD-43).
2. **Отметка `checked` имеет ровно один авторитет (AD-20, AD-49).** Для `CHECKLIST` + `RECURRING`
   авторитетен только `checklist_state` выбранного occurrence, `checked` в Yjs не читается и не пишется;
   без расписания и при one-time авторитетен документ. Путь overlay уже реализован (E7-S4/S7) и не
   переписывается: S3 добавляет **вторую половину** — запись `checked` в документ там, где он авторитетен,
   и делает выбор режима одной чистой функцией, а не двумя ветками в разметке.
3. **Правка идёт контентным путём, а не outbox** (E4, AD-5, AD-30). Пункты живут в Yjs, их правка — это
   Yjs-транзакция → строка `yjs_updates` → кадр в сокет; outbox, `CREATE_NOTE`, расписания и workspace-
   операции не трогаются. Схема остаётся **v7**: ни новых таблиц, ни колонок, ни миграций; `checklist_state`
   в `occurrences` остаётся overlay, а не вторым хранилищем.

**Почему 6 стори.** Каждая стори закрывает один тип доказательства и оставляет репозиторий зелёным:

| Стори | Что доказывает |
| --- | --- |
| S1 | элемент `items` ровно по контракту: `id` immutable ULID, `text` — `Y.Text`, `checked` — boolean, неизвестные поля запрещены; есть единственная дверь записи, которая персистит правку до отправки и не ослабляет предел документа |
| S2 | на `CHECKLIST`-заметке можно добавить пункт, править текст посимвольно и удалить пункт; пункт при правке не пересоздаётся; правка видна сразу и durable, без WebView и без сети |
| S3 | порядок пунктов меняется существующими средствами (кнопки), `id` при этом не переиспользуются и не теряются; `checked` пишется ровно в один авторитет — документ или overlay occurrence |
| S4 | заголовок чек-листа подчинён одному правилу и одному писателю: первый непустой пункт или ручной заголовок, тот же дебаунс, `notes.title` пишет только контентный слой |
| S5 | правка переживает офлайн и доезжает после reconnect; предел документа и неизвестная схема не врут; чужое поколение и отзыв доступа не применяются; фикстуры `yjsSchema` исполняются на пути записи |
| S6 | сквозной сценарий эпика, раздел `[E9]` в `measurements.md` и отчёт эпика |

Разделять иначе — значит либо смешать в одной стори форму элемента, экран и авторитет `checked` и потерять
проверяемость, либо оставить «полу-чек-лист» (экран без формы элемента, форма без экрана), который
доделывает следующая стори.

Источник объёма — спина (AD-4, AD-5, AD-14, AD-20, AD-26, AD-30, AD-34, AD-35, AD-38, AD-39, AD-41,
AD-43, AD-44, AD-45, AD-49, AD-50, AD-51, AD-55), контракт 1.1.0 и `deferred-work.md`. Источник чисел —
контракт, спина и `measurements.md` (§ `[E6]`, `[E7]`, `[E8]`). Архитектура и контракт **не меняются**.

## Requirements Inventory

### Functional Requirements

FR1 (AD-4, AD-43, AD-38) — **Форма элемента `items`.** `items` — `Y.Array` из `Y.Map` с ровно тремя полями:
`id` (immutable ULID, 26 символов, `^[0-9A-HJKMNP-TV-Z]{26}$`), `text` (**`Y.Text`**), `checked` (boolean).
Неизвестное поле — документ вне схемы v1 (типизированный отказ), а не «лишнее, которое можно игнорировать».
`id` никогда не переиспользуется; дубликат `id` — отказ целиком, а не «первый победил» (фикстура
`duplicate checklist item id` → `DOCUMENT_SCHEMA_INVALID`, `atomic: true`). Строковый `text` — тоже
документ вне схемы: читатель отвечает типизированным отказом, а не пустой строкой. → S1, S5.

FR2 (AD-5, AD-25, AD-34, AD-49) — **Одна дверь записи.** Добавление, правка текста, удаление, перестановка и
`checked`-в-документе выполняются Yjs-транзакцией над открытым `Y.Doc` и проходят **тот же** путь, что правка
редактора: проверка schemaVersion → проверка предела → `Y.applyUpdate` → `commitLocalUpdate` (строка
`yjs_updates`, затем `send`). Ни outbox, ни `CREATE_NOTE`, ни `POST /sync/push`, ни расписание, ни
workspace-операции не участвуют. Строка персистится **до** отправки; `send === false` оставляет её
`acked = 0` и не теряет. → S1, S2, S3, S5.

FR3 (R6, AD-27, AD-50, AD-41) — **Экран чек-листа.** Экран открытой заметки показывает пункты в порядке
документа и даёт добавить пункт (новый ULID, `checked = false`), править текст посимвольно и удалить пункт.
Правка текста не пересоздаёт пункт: тот же `Y.Map` и тот же `Y.Text`, меняется содержимое. Решения экрана —
в чистых функциях, разметка — по словарю `testID`; рендерера в стеке нет, поэтому доказательство —
чистые функции + статический страж + настоящий `Y.Doc` + настоящая SQLite. WebView в чек-лист не
вовлекается: `editor-web` остаётся схемой `TEXT`. → S2.

FR4 (R6, AD-4, AD-20, AD-49) — **Порядок и отметка.** Перестановка пункта меняет порядок `Y.Array` и
сохраняет `id`, текст и `checked` пункта; новый `id` при перестановке не создаётся, старый не теряется.
`checked` пишется ровно в один авторитет: документ — когда расписания нет или оно `ONE_TIME`; overlay
occurrence — когда `CHECKLIST` + `RECURRING` (путь E7-S4/S7, не переписывается). → S3.

FR5 (AD-26, AD-47) — **Заголовок чек-листа.** Правило одно: непустой ручной `Y.Text('title')`
(после `trim`) → он; иначе первый непустой пункт (после `trim`); иначе `NULL` и плейсхолдер строки списка.
`notes.title` пишет **тот же** единственный писатель (`titleWriter`, дебаунс 300 мс, `title IS NOT ?`);
второго писателя и второй колонки нет. → S4.

FR6 (R8, AD-5, AD-30, AD-36) — **Офлайн и доставка.** Правка чек-листа работает без сети: строка
`yjs_updates` появляется, `send` возвращает `false`, ничего не теряется. При подключении неподтверждённый
хвост открытой заметки (`acked = 0`, `quarantined = 0`) переотправляется в порядке `seq` через существующий
`sendUpdate`; `acked` при этом **не** ставится (только DV, AD-5/AD-34). Порядок сессии AD-30 не
переставляется, второй оркестратор не появляется. Ответ и правка чужого поколения (`epoch`, AD-36) не
применяются. → S5.

FR7 (AD-43, AD-35, AD-55) — **Пределы и read-only.** Неизвестная `meta.schemaVersion` выключает правку
чек-листа: ни строки, ни кадра, документ байт-в-байт прежний. Правка, после которой документ стал бы больше
`PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288), отвергается существующим `DOCUMENT_TOO_LARGE` с
`limitBytes` и показывает **существующую** полоску `note-view-document-too-large`. Второй константы,
второго измерения, второго экрана и второго текста нет. → S2, S5.

FR8 (AD-44) — **Conformance.** Фикстуры `yjsSchema` исполняются на пути записи: пустой CHECKLIST-документ
принимается, дубликат `id` отвергается целиком, элемент с неизвестным полем и элемент со строковым `text`
отвергаются типизированно; `sync`/`noteLifecycle` не переписываются. → S1, S5, S6.

FR9 (AD-39) — **Наблюдаемость без контента.** Счётчики (число пунктов, число строк хвоста, размеры в
байтах, коды, `seq`) логируются; ни текста пункта, ни `checklistState`, ни payload, ни base64 — никогда.
→ S1–S6.

FR10 (R7, R12, R13, R14, R15) — **Границы смежных требований названы.** Совместное редактирование и
awareness (R7), occurrence-состояние (R12) уже закрыто E7 и здесь не переписывается; восстановимое
удаление (R13) и контракт (R14) не меняются; вложения (R15) остаются вне объёма. → Приложение B.

### NonFunctional Requirements

NFR1 — **Гейты каждой стори:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — код 0. `npx steiger` без `./src` не запускать (TTY).
NFR2 — **Тесты без сети и без WebView:** настоящий `Y.Doc` (`yjs 13.6.33`) и настоящая SQLite
(`openTestDatabase`); `globalThis.fetch`/`WebSocket` в setup бросают; рендерера в стеке нет
(`react-test-renderer`/`@testing-library/react-native` отсутствуют), поэтому решения экрана проверяются
чистыми функциями, а разметка — статическим стражем.
NFR3 — **Контент не логируется (AD-39):** ни текста пункта, ни `checklistState`, ни байтов апдейта, ни
base64 — в `console`, отчётах и evidence. Разрешены идентификаторы, коды, счётчики и размеры.
NFR4 — **Границы:** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`, `sync-core.json`),
`ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`,
`editor-web/`, `scripts/` — без diff. Новых зависимостей нет.
NFR5 — **Числа не выдумываются:** документ 524 288 (`PROTOCOL_LIMITS.maxEncodedDocumentBytes`), апдейт
921 600, кадр 1 048 576, awareness 16 384, ULID 26, схема документа 1, схема клиента v7, дебаунс 300.
Второй литерал запрещён; стражи `src/protocol/__tests__/limits.test.ts`,
`src/shared/lib/content/document/__tests__/documentLimit.test.ts`,
`src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` не дублируются.
NFR6 — **Схема не меняется.** `LATEST_SCHEMA_VERSION` остаётся 7, миграций нет, `SESSION_SCOPED_TABLES` —
те же восемь таблиц; `occurrences.checklist_state` — overlay, а не второе хранилище.
NFR7 — **Трассируемость:** одна стори — один коммит `feat(E9-S<n>): …` (коммит делает разработчик стори).
Нарезка коммитит только документы (`docs(E9): …`).
NFR8 — **Слои (AD-50):** запись и чтение пунктов — в `shared/lib/content`; порт сессии и модель экрана — в
`entities/note`; действия пользователя — в `features/edit-checklist`; экран — существующий
`pages/note-view`. `pages`/`widgets` не импортируют `shared/lib`; `heroui-native` и `StyleSheet.create` —
только в `src/shared/ui`; hex — только в токенах; `steiger.config.ts` — только точечное исключение на срез
с причиной, `local/pages-no-shared-lib` не ослабляется.
NFR9 — **Не ломать E1–E8:** список, корзина, черновики, сессия, prefetch, бюджет, офлайн, открытая заметка,
редактор `TEXT`, предел документа, read-only по схеме, компакция по DV (включая DS-строку), outbox-байты,
порядок AD-30, расписание, occurrence, overlay, workspace и приглашения остаются зелёными. Переписанные
ожидания называются с причиной в отчёте стори.
NFR10 — **Стенд:** Windows, PowerShell 5.1 — нет `&&`, нет `rg`, нет `curl.exe`; поиск — `Select-String`.
Кириллица в `.md` правится файловым инструментом, а не `Set-Content` без `-Encoding UTF8`.
NFR11 — **Честность:** ни один AC не закрывается словами «проверено глазами»; замер `[E9]` — на хосте, со
стендом и дословной командой; отсутствие числа называется, а не заменяется оценкой.

### Additional Requirements

AR1 (AD-4, AD-38) — **Форма элемента — контракт, а не удобство.** Поля ровно `id`/`text`/`checked`;
`text` — `Y.Text`; неизвестное поле — отказ; строковый или отсутствующий `text` — отказ; чтение ничего не
чинит и ничего не пишет (AD-43).
AR2 (AD-5, AD-25, AD-34) — **Durable before send не ослабляется.** Порядок «`yjs_updates` → `send`» не
переставляется и не батчится; `acked` ставит только компакция по DV; критерий AD-34 + Q1 (структуры по DV,
delete set отдельной pending-строкой `acked = 0`) не меняется, второго критерия не появляется.
AR3 (AD-20, AD-49) — **Один авторитет `checked`.** Overlay-путь E7-S4/S7 не переписывается; документ
пишется только там, где он авторитетен; режим выбирает одна чистая функция, а не JSX.
AR4 (AD-26) — **Один писатель `notes.title`.** Правило CHECKLIST живёт в контентном слое и передаёт
готовое значение существующему `writeNoteTitle`; дебаунс 300 мс и `title IS NOT ?` не меняются.
AR5 (AD-30, AD-36) — **Сессия и поколение.** Порядок AD-30 не переставляется: один push/один pull,
страница+курсор одной транзакцией; ответ/правка чужого `epoch` отбрасывается до применения; fence отзыва
доступа отвергает правку до кодирования кадра и до записи.
AR6 (AD-35, AD-43, AD-55) — **Пределы.** Одна константа документа, одно измерение (`document/measure.ts`),
существующий отказ `DOCUMENT_TOO_LARGE` и существующая полоска; неизвестная схема — read-only без «починки».
AR7 (AD-44) — **Conformance.** `yjsSchema` исполняется на путях чтения и записи; неисполнимое названо.
AR8 (AD-45) — **Сборка и ассет.** `editor-web/` не пересобирается и не расширяется чек-листом: схема
ProseMirror остаётся `TEXT`-схемой (`editor-web/src/schema.ts:37`).
AR9 (AD-50, AD-52, AD-53) — **Слои и UI.** Один новый срез действий (`features/edit-checklist`) под первого
потребителя; модели и UI — в существующем `entities/note`; экран — существующий `pages/note-view`;
точечное снятие `fsd/insignificant-slice` — с причиной.
AR10 — **Стек без изменений.** Новых зависимостей нет: ни drag-and-drop, ни UI-китов, ни state-менеджеров,
ни date/email-валидаторов. Перестановка — кнопки на существующих примитивах `shared/ui`.
AR11 (AD-39) — **Без содержимого.** В отчётах и evidence — только id, коды, счётчики, размеры и `seq`.
AR12 — **Не ломать E1–E8.** Существующие тесты зелёные; переписанные ожидания названы с причиной.

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 | E9-S1, E9-S5 | элемент ровно по контракту; неизвестные поля и строковый `text` — отказ; дубликат `id` — отказ целиком |
| FR2 | E9-S1, E9-S2, E9-S3, E9-S5 | одна дверь записи: schemaVersion → предел → `applyUpdate` → `commitLocalUpdate` |
| FR3 | E9-S2 | экран: добавить/править текст/удалить, пункт не пересоздаётся |
| FR4 | E9-S3 | перестановка без переиспользования `id`; `checked` — один авторитет |
| FR5 | E9-S4 | правило заголовка и единственный писатель |
| FR6 | E9-S5 | офлайн, переотправка хвоста при подключении, epoch |
| FR7 | E9-S2, E9-S5 | предел и read-only по схеме для чек-листа |
| FR8 | E9-S1, E9-S5, E9-S6 | фикстуры `yjsSchema` на пути записи |
| FR9 | E9-S1…E9-S6 | счётчики без контента |
| FR10 | Приложение B | R7/R12–R15 названы и не переписываются |
| NFR1–NFR11 | E9-S1…E9-S6 | гейты, тесты без сети, границы, числа, схема, слои, стенд, честность |
| AR1, AR7 | E9-S1, E9-S5 | форма элемента, conformance |
| AR2 | E9-S1, E9-S3, E9-S5 | durable before send, критерий AD-34 + Q1 |
| AR3 | E9-S3 | один авторитет `checked` |
| AR4 | E9-S4 | один писатель заголовка |
| AR5 | E9-S2, E9-S5 | сессия, epoch, fence |
| AR6 | E9-S1, E9-S5 | предел, read-only |
| AR8 | E9-S2 | `editor-web` не расширяется |
| AR9 | E9-S2, E9-S3 | слои, точечное исключение Steiger |
| AR10 | E9-S3 | без новых зависимостей |
| AR11 | E9-S1…E9-S6 | AD-39 |
| AR12 | E9-S1…E9-S6 | не ломать E1–E8 |

**Сознательно не покрыто стори реализации:**

| Пункт | Почему не стори |
| --- | --- |
| Создание `CHECKLIST`-заметки из UI | `CREATED_NOTE_TYPE = 'TEXT'` (`src/shared/lib/sync/notes.ts:57`), `CreateNoteRequest.type` контракта допускает `CHECKLIST`, но кнопка «новый чек-лист» — это R8/E6-поверхность создания, а не R6. Названо в Приложении B, п. 1: сценарий эпика начинается с `CHECKLIST`-заметки, пришедшей из проекта |
| Совместное редактирование и awareness (R7) | Протокол поддерживает, UI не делается; перестановка в многопользовательском режиме имеет названный риск (см. Риски, п. 3) |
| Q2 — серверная чистка `Y.Doc`, надгробия, клиентский rebase | Уровень поколений и объёма документа (AD-35), а не пунктов |
| Вариант B — durable delete set (контракт 1.2.0) | Удаление пункта в Yjs не «подтверждается» быстрее, чем раньше: DS-строка живёт `acked = 0` до смены generation |
| Второй экран/маршрут для чек-листа | AD-50: срез под первого потребителя; чек-лист приходит на существующий экран заметки |
| Расширение `editor-web` чек-листом | Схема ProseMirror — только `TEXT` (`editor-web/src/schema.ts:37–57`); нарезка не доказала обратного |
| Массовые операции, вложенные пункты, drag-and-drop | Контракт `items` плоский, вложенности нет; новых зависимостей нет (AR10) |
| Undo/redo пунктов | `prosemirror-history`/`Y.UndoManager` — отдельное решение (дело E4, OQ3) |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

Не пересматривается.

### Epic 2: Authorized content bootstrap (закрыт)

Вход, проекция, prefetch, бюджет и вытеснение. E9 пользуется готовыми `openNoteDocument`,
`readNoteContentState`, `enforceContentBudget` и не меняет их.

### Epic 3: Open note in real time (закрыт)

Сокет, tail, компакция по DV. E9 не открывает новых сокетов: чек-лист живёт в том же документе и той же
сессии заметки.

### Epic E3H: Session, errors, diagnostics (закрыт)

Офлайн-старт, предел на экране, потолок кадра, счётчики хвоста, страж delete set. E9 переиспользует предел и
полоску, а не заводит вторые.

### Epic E4: Редактор `TEXT` (закрыт)

Ввод и durable-персист правки, схема на границе, `clientID`, предел документа. E9 повторяет **форму** этого
пути для чек-листа и не трогает `editor-web`.

### Epic E5: Q1 — структурная компакция хвоста (закрыт)

Структуры впитываются, delete set остаётся одной pending-строкой. E9 критерий не меняет и второй не вводит.

### Epic E6: Синхронизация — намерение, сессия, доверие (закрыт)

Outbox байтами, push, pull, барьер авторизации, конфликты, оркестратор, корзина. E9 не добавляет ни одной
команды в outbox: правка пунктов — контент.

### Epic E7: Расписания и occurrence (закрыт)

Даты считает сервер, `checklist_state` — overlay occurrence, `checked` имеет режим авторитета. E9
переиспользует этот режим и не переписывает ни `toggle-checklist-item`, ни `occurrenceChecklist`.

### Epic E8: Workspace, участники и приглашения (закрыт)

Онлайн-мутации AD-48 без второй очереди. E9 не касается ни одной workspace-операции.

### Epic 9: Чек-лист — пункты в документе, отметки по режиму (этот проход)

**Цель.** Пользователь открывает заметку `CHECKLIST` и работает с ней как со списком: добавляет пункты,
правит их текст посимвольно, удаляет, переставляет и отмечает выполнение; пустые и повторяющиеся
идентификаторы не появляются, текст не превращается в пустую строку, порядок и `checked` имеют ровно один
источник, заголовок строки списка объясним, а сделанное без сети не теряется и доезжает после reconnect.

**FRs covered:** FR1–FR10. **NFRs:** NFR1–NFR11. **AR:** AR1–AR12. **Стори:** 6 (E9-S1…E9-S6).

### Epics после E9 — не нарезаются в этом проходе

- **Создание `CHECKLIST`-заметки из UI** (`CREATED_NOTE_TYPE`), если владелец продукта решит, что пустой
  чек-лист должен создаваться на клиенте, а не приходить с сервера.
- **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.**
- **Durable delete set (вариант B, контракт 1.2.0).**
- **R7 — совместное редактирование и awareness-UI** (включая безопасную перестановку при нескольких
  писателях).
- **Поиск, вложения, E2EE, web/PWA.**
- **Уборка Q16-хвоста** (`transport.ts`, пакеты шаблона) перед следующим нативным релизом.
- **Приёмка на устройстве** и Node 24.x (спина) против Node 22.23.4 стенда.

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка |
| --- | --- | --- | --- | --- | --- |
| E9-S1 | Элемент `items` по контракту и одна дверь записи | `id` immutable ULID, `text` — `Y.Text`, `checked` — boolean, неизвестные поля запрещены; запись идёт `commitLocalUpdate` и не ослабляет предел | — | AD-4, AD-5, AD-25, AD-34, AD-38, AD-43 | `vitest` (round-trip элемента, пустой `Y.Text`, неизвестное поле, строковый `text`, дубликат `id`, лимит, durable-before-send), фикстуры `yjsSchema` |
| E9-S2 | Экран чек-листа: добавить, править текст, удалить | на `CHECKLIST`-заметке пункт добавляется, текст правится посимвольно, пункт удаляется; пункт не пересоздаётся; правка durable и видна сразу | E9-S1 | AD-27, AD-38, AD-41, AD-43, AD-50, AD-52, AD-53 | `vitest` (модель экрана, контроллер на настоящем `Y.Doc` и SQLite, число живых пунктов, идентичность `Y.Map`/`Y.Text`), страж разметки |
| E9-S3 | Перестановка пунктов и `checked` с одним авторитетом | порядок меняется кнопками; `id` не переиспользуются и не теряются; `checked` пишется либо в документ, либо в overlay occurrence | E9-S2 | AD-4, AD-14, AD-20, AD-30, AD-49, AD-50 | `vitest` (порядок, набор `id`, один живой пункт на `id`, тексты сохранены, recurring не пишет Yjs), `Select-String` |
| E9-S4 | Заголовок чек-листа: одно правило, один писатель | ручной заголовок или первый непустой пункт; `notes.title` через существующий писатель с тем же дебаунсом | E9-S2 | AD-26, AD-47, AD-25 | `vitest` (правило, `NULL`, идемпотентность, один `UPDATE` на окно), `Select-String` «один писатель» |
| E9-S5 | Офлайн, предел, read-only и conformance | правка без сети доезжает после reconnect; предел и неизвестная схема не врут; чужое поколение и отзыв не применяются; фикстуры исполняются | E9-S3 | AD-5, AD-30, AD-34, AD-35, AD-36, AD-38, AD-43, AD-44, AD-55 | `vitest` (переотправка по `seq`, `acked` не ставится, лимит, read-only, epoch, fence, фикстуры), стражи лимитов |
| E9-S6 | Сквозной сценарий, `[E9]` и отчёт эпика | чек-лист наполняется, правится, переставляется, переживает перезапуск и офлайн; pull сводит; recurring берёт `checked` из overlay; замер и отчёт | E9-S4, E9-S5 | AD-30, AD-34, AD-39, AD-44, AD-49, AD-50 | `vitest` (сквозной сценарий), `npm run ci` = 0, § `[E9]` в `measurements.md`, `git diff --numstat` = 0 удалений |

## Epic E9: стори

Полные тексты — `_bmad-output/implementation-artifacts/epic-9-checklist/stories/`:
`E9-S1-items-element-and-single-write-door.md`,
`E9-S2-checklist-screen-add-edit-remove.md`,
`E9-S3-reorder-and-checked-authority.md`,
`E9-S4-checklist-title-rule-and-single-writer.md`,
`E9-S5-offline-limits-read-only-and-conformance.md`,
`E9-S6-end-to-end-checklist-scenario-measurements-and-report.md`.
Ниже — то, без чего следующий проход не начнётся: цель, зависимости, AD, файлы, ключевые AC.

### E9-S1 — Элемент `items` по контракту и одна дверь записи

**Цель.** `items` перестаёт быть «массивом чего-то»: элемент — `Y.Map` ровно с `id`/`text`/`checked`, где
`text` — `Y.Text`; читатель отвечает типизированным отказом на документ вне схемы вместо пустой строки; и
появляется единственная дверь записи, которая персистит правку до отправки и упирается в существующий предел
документа.

**Зависимости.** Нет. Фундамент: без формы элемента и двери записи экран писать некуда.

**AD.** AD-4 (схема v1), AD-5/AD-25/AD-34 (durable before send, одна транзакция, критерий компакции),
AD-38 (типизированные отказы, неизвестное — `Unsupported`), AD-43 (документ не по схеме не «чинится»).

**Файлы и пути.** `src/shared/lib/content/checklist/item.ts` (новый: поля элемента, разбор `text`/`checked`,
проверка неизвестных полей), `src/shared/lib/content/checklist/read.ts` (строгий `text`), 
`src/shared/lib/content/checklist/write.ts` (новый: создание элемента, вставка, правка текста, удаление,
генерация `id`), `src/shared/lib/content/checklist/edit.ts` (новый: `commitChecklistMutation` — предел,
применение, `commitLocalUpdate`), `src/shared/lib/content/index.ts` (публичный API), 
`src/shared/lib/content/document/schema.ts` (только комментарий о форме `items`), тесты
`content/checklist/__tests__/{item,write,edit,read}.test.ts`, `src/test/contract/yjsSchemaFixtures.test.ts`.

**Ключевые AC.**

- **Given** новый пункт, **When** он записывается, **Then** элемент — `Y.Map` с ключами ровно
  `id`/`text`/`checked`; `id` — ULID из `createUlid()` (26 символов, `ULID_PATTERN`), `text` — `Y.Text`,
  `checked` — boolean; после `Y.encodeStateAsUpdate` → `Y.applyUpdate` в новый документ элемент читается
  тем же (`text` — `YText`, значение сохраняется), а пустой `Y.Text` переживает раунд-трип и читается как
  `''` (проверено пробой на `yjs 13.6.33`, см. Приложение A).
- **Given** документ, где `text` — строка (как в сегодняшнем `yjsSchemaFixtures.test.ts:70`), **When** он
  читается, **Then** типизированный отказ (`CHECKLIST_UNSUPPORTED_TEXT`), а не пустая строка и не тихое
  приведение; документ не изменился ни на байт (`encodeStateAsUpdate` до/после равны).
- **Given** элемент с неизвестным полем (`extra`), **Then** типизированный отказ
  (`CHECKLIST_UNSUPPORTED_ITEM`); **Given** элемент не-`Y.Map` или `id` не ULID, **Then** тот же код, что и
  сегодня; **Given** два живых пункта с одним `id`, **Then** `CHECKLIST_DUPLICATE_ITEM_ID` (как в фикстуре
  `duplicate checklist item id`, `atomic: true`) и запись дубликата невозможна.
- **Given** правка текста «abc» → «abXc», **When** она применяется, **Then** пункт **не** пересоздан: тот же
  объект `Y.Map` и тот же объект `Y.Text` (`===` до и после), `id` и `checked` не изменились, число живых
  пунктов прежнее; **Given** замена содержимого целиком, **Then** тот же `id` и тот же `Y.Text`, текст
  равен новому.
- **Given** `commitChecklistMutation`, **When** документ после правки стал бы больше
  `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288), **Then** отказ `DOCUMENT_TOO_LARGE` с `limitBytes`,
  документ и `yjs_updates` не изменены, кадр не отправлен, второго литерала и второго измерения нет;
  **Given** правка в пределах, **Then** сначала строка `yjs_updates`, затем `send`, и `send === false`
  оставляет строку `acked = 0`.
- **Given** отозванный доступ (`isNoteFenced`), **When** правка, **Then** `ContentError('ACCESS_REVOKED')`
  до кодирования кадра и до записи (как в `commitLocalUpdate`); **Given** чужая generation, **Then**
  типизированный отказ, ничего не записано (AD-35).
- **Given** гейты и conformance, **Then** 0; фикстуры `yjsSchema` исполняются; `contracts/`, спина,
  `transport.ts`, `src/protocol/`, `package.json`, `editor-web/` — без diff; новых зависимостей нет.

### E9-S2 — Экран чек-листа: добавить, править текст, удалить

**Цель.** У `CHECKLIST`-заметки появляется экран: строки в порядке документа, «Добавить пункт», правка
текста посимвольно и удаление. Правка идёт через порт сессии (`noteSession`) в контентный слой, без
WebView и без outbox. Пустой чек-лист — состояние, а не ошибка; пункт при правке не пересоздаётся.

**Зависимости.** E9-S1 (форма элемента и дверь записи).

**AD.** AD-27 (владелец контента — нативный `Y.Doc`), AD-38 (`Unsupported`), AD-41 (три состояния),
AD-43 (схема на границе), AD-50 (слои), AD-52/AD-53 (обёртки и токены).

**Файлы и пути.** `src/shared/lib/content/document/editability.ts` (второй предикат
`resolveChecklistEditability`, `resolveNoteEditability` не меняется),
`src/entities/note/model/noteSession.ts` (порт чек-листа рядом с `readEditorDocument`: гейт схемы, предел,
`commitLocalUpdate`), `src/entities/note/model/checklistEditorState.ts` (новый: чистая модель строк и
действий), `src/entities/note/model/useChecklistEditor.ts` (новый: хук-композиция),
`src/entities/note/ui/{ChecklistEditor,ChecklistItemRow}.tsx` (новые), `src/features/edit-checklist/`
(новый срез: `model/checklistActionState.ts`, `ui/{AddItemButton,ChecklistItemTextInput,ChecklistItemDelete}.tsx`),
`src/pages/note-view/model/noteViewState.ts` (режим `checklist` в `NoteViewKind`),
`src/pages/note-view/ui/NoteViewPage.tsx` (ветка чек-листа вместо read-only тела),
`steiger.config.ts` (точечное исключение на новый срез, если понадобится), тесты
`entities/note/model/__tests__/{checklistEditorState,useChecklistEditor}.test.ts`,
`features/edit-checklist/model/__tests__/checklistActionState.test.ts`,
`pages/note-view/model/__tests__/noteViewState.test.ts` (+режим), `src/test/__tests__/checklistBoundary.test.ts`.

**Ключевые AC.**

- **Given** `CHECKLIST`-заметка с известной схемой, **When** экран открыт, **Then** строки берутся из
  документа в его порядке (`id`, `text`), `checked` — по режиму авторитета (S3), пустой чек-лист даёт
  состояние `checklist-empty` с действием «Добавить пункт», а не ошибку.
- **Given** «Добавить пункт», **When** действие выполнено, **Then** в `items` добавлен ровно один пункт с
  новым ULID и `checked = false`, конец списка — его позиция; повторное нажатие без правки текста не создаёт
  второй пункт молча (одно нажатие — один пункт).
- **Given** ввод в поле пункта, **When** текст меняется, **Then** меняется `Y.Text` этого пункта
  (посимвольно, без пересоздания `Y.Map`), `id` неизменен, `checked` неизменен; пустой текст допустим и не
  удаляет пункт; на каждое подтверждённое изменение — не более одной строки `yjs_updates`.
- **Given** удаление, **When** подтверждено, **Then** из `items` исчезает ровно один пункт, остальные
  сохраняют порядок и `id`; удалённый `id` не появляется снова в этой сессии.
- **Given** неизвестная `meta.schemaVersion`, **Then** экран показывает read-only с существующей причиной
  (`SCHEMA_UNSUPPORTED`) и **не** отправляет ни одной правки: ни строки `yjs_updates`, ни кадра.
- **Given** экран, **Then** решения — в чистых функциях (`checklistEditorState`, `noteViewState`), разметка
  содержит `testID` `note-checklist-editor`, `note-checklist-item`, `note-checklist-item-text`,
  `note-checklist-item-add`, `note-checklist-item-remove`, `note-checklist-empty`; статический страж
  проверяет разметку, отсутствие импортов `shared/lib` из `pages`/`widgets`, `heroui-native` вне
  `shared/ui` и hex вне токенов; `editor-web/` без diff.
- **Given** гейты, **Then** 0; схема v7 и `SESSION_SCOPED_TABLES` не тронуты; миграций нет.

### E9-S3 — Перестановка пунктов и `checked` с одним авторитетом

**Цель.** Порядок пунктов меняется кнопками «вверх/вниз» без новых зависимостей; `id` при перестановке не
переиспользуются и не теряются; `checked` пишется ровно в один авторитет — в документ (нет расписания или
`ONE_TIME`) либо в overlay occurrence (`CHECKLIST` + `RECURRING`), и режим выбирает одна чистая функция.

**Зависимости.** E9-S2 (экран и действия).

**AD.** AD-4 (порядок — порядок `Y.Array`), AD-14 (даты и `occurrence.id` — серверные), AD-20/AD-49 (один
авторитет `checked`), AD-30 (порядок сессии), AD-50 (слои).

**Файлы и пути.** `src/shared/lib/content/checklist/write.ts` (`moveItem`: пересоздание пункта с тем же
`id` и тем же текстом в одной транзакции — единственный исполнимый способ, см. Приложение A),
`src/shared/lib/content/checklist/item.ts` (`sameId`-проверки), `src/entities/note/model/checklistEditorState.ts`
(`moveUp`/`moveDown`, `checkAction`), `src/features/edit-checklist/model/checklistActionState.ts`
(режим `document|overlay|unsupported`), `src/features/edit-checklist/ui/ChecklistItemRow` (кнопки
перестановки и переключатель), `src/entities/occurrence/model/occurrenceChecklist.ts` **не меняется**
(используется `resolveChecklistAuthority`), `src/features/toggle-checklist-item/*` **не меняется**
(overlay-путь вызывается как есть), тесты
`content/checklist/__tests__/write.test.ts` (+move), `entities/note/model/__tests__/checklistEditorState.test.ts`
(+move/toggle), `features/edit-checklist/model/__tests__/checklistActionState.test.ts`,
`src/test/__tests__/checklistAuthorityBoundary.test.ts`.

**Ключевые AC.**

- **Given** три пункта, **When** второй переставляется вверх, **Then** порядок в `items` — 2,1,3; набор
  `id` совпадает с прежним; тексты и `checked` каждого пункта сохранены; живых пунктов столько же; после
  раунд-трипа (`encodeStateAsUpdate` → `applyUpdate`) результат тот же.
- **Given** попытка перестановки за границы, **Then** типизированный отказ без изменения документа;
  **Given** документ, где после слияния два живых пункта имеют один `id`, **Then** чтение даёт
  `CHECKLIST_DUPLICATE_ITEM_ID` и экран показывает read-only «документ вне схемы», а не «первый победил».
- **Given** отсутствие расписания или `ONE_TIME`, **When** пользователь отмечает пункт, **Then** меняется
  `checked` **в документе** (одна Yjs-транзакция), overlay не читается и не показывается, `PATCH_OCCURRENCE`
  не ставится.
- **Given** `CHECKLIST` + `RECURRING` с выбранным occurrence, **Then** переключатель меняет только
  `checklistState` через существующий `toggleOccurrenceItem` (полная карта, `baseVersion` occurrence), а
  Yjs-документ **не** меняется: ни `transact`, ни `yjs_updates`, ни `applyUpdate` в этом пути
  (`Select-String` по срезу overlay — пусто).
- **Given** неизвестные `noteType`/`scheduleKind`, **Then** `unsupported` (AD-38), не «наверное, документ».
- **Given** гейты, **Then** 0; `features/edit-checklist` не импортирует `@/shared/lib/*` и не импортирует
  `features/toggle-checklist-item` напрямую (композиция — на экране); новых зависимостей нет (ни
  drag-and-drop, ни gesture-библиотек).

### E9-S4 — Заголовок чек-листа: одно правило, один писатель

**Цель.** У чек-листа появляется **одно** правило заголовка: непустой ручной `Y.Text('title')` → он; иначе
первый непустой пункт; иначе `NULL` (и плейсхолдер строки списка, AD-47). Пишет `notes.title` тот же
единственный писатель с тем же дебаунсом 300 мс; второго писателя и второй колонки нет.

**Зависимости.** E9-S2 (правка пунктов, из которой заголовок и выводится).

**AD.** AD-26 (заголовок — производная с одним писателем), AD-47 (плейсхолдер до скачанного контента),
AD-25 (одна транзакция записи заголовка).

**Файлы и пути.** `src/shared/lib/content/document/checklistTitle.ts` (новый: `deriveChecklistTitle`),
`src/shared/lib/content/document/title.ts` (`resolveNoteTitle` — единая точка «какой заголовок у этого
документа»), `src/shared/lib/content/title/titleWriter.ts` (`:179` — вызов `resolveNoteTitle` вместо
`readNormalizedNoteTitle`), `src/shared/lib/content/index.ts` (публичный API), тесты
`content/document/__tests__/checklistTitle.test.ts`, `content/title/__tests__/titleWriter.test.ts`
(+случай CHECKLIST), `entities/note/model/__tests__/checklistEditorState.test.ts` (заголовок для экрана).

**Ключевые AC.**

- **Given** ручной `Y.Text('title')` = `"  Покупки  "` и пункты `["", "хлеб"]`, **When** считается заголовок,
  **Then** `"Покупки"` (trim, AD-26); **Given** пустой ручной заголовок и пункты `["", "  хлеб  ", "молоко"]`,
  **Then** `"хлеб"`; **Given** пустой ручной заголовок и все пункты пустые (или пунктов нет), **Then** `NULL`.
- **Given** заголовок изменился (правка пункта или ручного заголовка), **When** окно дебаунса истекло,
  **Then** `notes.title` обновлён ровно одной записью через `UPDATE_NOTE_TITLE_SQL`
  (`title IS NOT ?`), повторный пересчёт того же значения не пишет строку, `subscribeTitleWrites` даёт одно
  событие на окно (AD-26).
- **Given** `CHECKLIST`, **Then** `notes.title` пишет только контентный слой: `Select-String` по `src`
  находит единственное место записи (`UPDATE notes SET title`) — в `titleWriter`; экран и действия
  заголовок не пишут.
- **Given** пункт, ставший первым непустым, **Then** заголовок меняется и в документе, и в `notes.title`
  без второго прохода; **Given** удаление всех непустых пунктов, **Then** `notes.title` → `NULL`, а строка
  списка показывает существующий плейсхолдер (AD-47), а не пустую строку.
- **Given** гейты, **Then** 0; `TITLE_DEBOUNCE_MS` (300) не менялся, второй константы нет; `pages` не
  импортирует `shared/lib`.

### E9-S5 — Офлайн, предел, read-only и conformance

**Цель.** Правка чек-листа работает без сети и **доезжает** после reconnect: неподтверждённый хвост открытой
заметки (`acked = 0`, `quarantined = 0`) переотправляется в порядке `seq` существующим `sendUpdate`, без
`acked`, без нового триггера и без перестановки порядка AD-30. Предел документа и неизвестная схема не врут;
чужое поколение и отзыв доступа не применяются; фикстуры `yjsSchema` исполняются на пути записи.

**Зависимости.** E9-S3 (полный путь записи — добавление, правка, удаление, перестановка, `checked`).

**AD.** AD-5/AD-34 (durable before send, `acked` только по DV), AD-30 (порядок сессии), AD-35 (generation),
AD-36 (epoch), AD-38 (коды), AD-43 (схема), AD-44 (conformance), AD-55 (бюджет не страдает).

**Файлы и пути.** `src/shared/lib/content/tail/resend.ts` (новый: `resendPendingTail` — читает `readTail`,
фильтрует `acked = 0 && !quarantined`, отправляет по `seq`, останавливается на первом `false`, ничего не
пишет), `src/shared/lib/content/index.ts` (публичный API), `src/entities/note/model/noteSession.ts`
(подписка на статус уже есть — `unsubscribeStatus`/`:714`: на `connected` зовётся переотправка; тот же
`epoch`/`generation`), тесты `content/tail/__tests__/resend.test.ts`,
`entities/note/model/__tests__/noteSession.test.ts` (+переотправка), `src/test/__tests__/checklistLimits.test.ts`,
`src/test/contract/yjsSchemaFixtures.test.ts` (+исполнение на пути записи).

**Ключевые AC.**

- **Given** правка чек-листа без сети, **Then** строка `yjs_updates` есть, `send` вернул `false`, `acked` не
  поставлен, документ и текст пунктов не потеряны; **Given** сеть вернулась, **When** статус стал
  `connected`, **Then** переотправка идёт в порядке `seq`, байты те же, что в строке; повторный `connected`
  повторяет отправку идемпотентно; `acked` по-прежнему не ставится (`Select-String` по `resend.ts` не
  находит `acked = 1`/`markAcked`).
- **Given** карантинная строка (`quarantined = 1`) или чужая generation, **Then** она не отправляется.
- **Given** правка, выводящая документ за `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, **Then**
  `DOCUMENT_TOO_LARGE` и существующая полоска `note-view-document-too-large` с числом из `limitBytes`;
  ни строки, ни кадра; **Given** 100 КиБ текста в пунктах, **Then** правка проходит (порог E4 не
  пересматривается — стражи лимитов не дублируются).
- **Given** `meta.schemaVersion = 2`, **Then** правка выключена, ни строки, ни кадра, документ байт-в-байт
  прежний; **Given** ответ/правка чужого `epoch`, **Then** не применяются (AD-36); **Given** отзыв доступа,
  **Then** `ACCESS_REVOKED` и никакой записи.
- **Given** фикстуры `yjsSchema`, **Then** пустой CHECKLIST-документ принимается (`items` пуст, чтение не
  создаёт корень), трасса дубликата `id` даёт `DOCUMENT_SCHEMA_INVALID`-эквивалент целиком
  (`CHECKLIST_DUPLICATE_ITEM_ID`), элемент с неизвестным полем и со строковым `text` отвергаются; `sync` и
  `noteLifecycle` не переписаны.
- **Given** компакция, **Then** критерий AD-34 + Q1 не изменён: удаление пункта даёт DS-строку `acked = 0`,
  второго критерия и второй ветки компакции нет; стражи
  `src/protocol/__tests__/limits.test.ts`,
  `src/shared/lib/content/document/__tests__/documentLimit.test.ts`,
  `src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` зелёные и не дублируются.
- **Given** гейты, **Then** 0; новых зависимостей нет; `src/protocol/` и `transport.ts` без diff.

### E9-S6 — Сквозной сценарий, `[E9]` и отчёт эпика

**Цель.** Доказать эпик целиком одним прогоном на настоящей SQLite, настоящем `Y.Doc` и `FakeTransport`:
`CHECKLIST`-заметка приходит в проект → пользователь добавляет три пункта → отмечает один → переставляет →
удаляет один → переживает перезапуск (документ собирается `snapshot + tail`) → правит офлайн → pull сводит
чужие изменения → recurring-заметка берёт `checked` из overlay и не пишет документ. Затем — раздел `[E9]`
в `measurements.md` и `epic-9-checklist-final-report.md`.

**Зависимости.** E9-S4, E9-S5.

**AD.** AD-30 (порядок сессии не меняется), AD-34 (компакция по DV), AD-39 (без контента в логах),
AD-44 (conformance), AD-49 (авторитет `checked`), AD-50 (слои).

**Файлы и пути.** `src/test/epic9/endToEnd.test.ts`, `src/test/epic9/support.ts`,
`src/test/__tests__/epic9Boundaries.test.ts`, `_bmad-output/implementation-artifacts/measurements.md`
(новый раздел `[E9]`), `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md`,
`_bmad-output/implementation-artifacts/evidence/E9-gates.txt`.

**Ключевые AC.**

- **Given** сценарий, **When** он прогоняется, **Then** на каждом шаге проверяется: пункты в `items` ровно
  по контракту; перестановка сохранила набор `id`; удаление оставило один `yjs_updates`-носитель без
  переиспользования `id`; перезапуск собрал тот же документ (`snapshot + tail`); офлайн-правка дала строку
  `acked = 0` и была переотправлена на `connected`; pull свёл входящий апдейт и не снял `acked`; recurring
  отдал `checked` из overlay и не изменил документ.
- **Given** прогон, **Then** ни одной строки `outbox`, ни одного `POST /sync/push` с командой чек-листа, ни
  одной новой миграции; порядок AD-30 (`pull → push → pull → tickets → yjs-exchange → compaction`) не
  изменён; компакция — только по DV.
- **Given** `measurements.md`, **Then** добавлен раздел `[E9]` со стендом, дословной командой, числом
  пунктов, строк `yjs_updates`, переотправок, байтов документа и медианой времени; старые разделы
  (§ S1–S3.4, G.1, E3H.*, E4-S1…S5, `E4`, `[Q1]`, `[E6]`, `[E7]`, `[E8]`) **не переписаны**:
  `git diff --numstat` по файлу даёт **0 удалений**.
- **Given** отчёт, **Then** `epic-9-checklist-final-report.md` содержит: список стори со статусом, что
  доказано и чем, числа § `[E9]`, отклонения от спины с причиной и честный перечень того, что эпик **не**
  доказывает (R7/awareness, вариант B, Q2, создание CHECKLIST-заметки, долги E4, Q16, поиск/вложения/E2EE/
  web, приёмка на устройстве, Node 22.23.4).
- **Given** conformance, **Then** фикстуры `yjsSchema` исполняются, неисполнимое названо с причиной.
- **Given** гейты, **Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; границы без diff; новых зависимостей нет.

## Обязательные решения → стори

| # | Решение | Стори |
| --- | --- | --- |
| 1 | Контентный путь, а не outbox: `commitLocalUpdate` → `yjs_updates` → кадр; outbox/`CREATE_NOTE`/расписания/workspace не трогаются; durable-before-send и байты не ослабляются | E9-S1 (дверь записи), E9-S2 (порт сессии), E9-S3, E9-S5 |
| 2 | Схема остаётся v7: пункты в Yjs, `occurrences.checklist_state` — overlay, не второе хранилище; новых таблиц/колонок/миграций нет | E9-S1, E9-S2, E9-S5 |
| 3 | `items` — ровно контракт: `Y.Array` из `Y.Map` с `id`/`text`(Y.Text)/`checked`; неизвестные поля запрещены; `id` не переиспользуется; дубликат — отказ целиком | E9-S1, E9-S3, E9-S5 |
| 4 | `text` — именно `Y.Text`: правка символов без пересоздания пункта; «string, потом перезапишем» нет | E9-S1 (форма и правка), E9-S2 (ввод) |
| 5 | `checked` — одна точка авторитета (AD-20/AD-49): recurring → overlay, иначе документ; один пункт не пишется двумя путями; E7-S7 не ломается | E9-S3 (+ S1: `checked` в элементе) |
| 6 | `title` — один писатель (AD-26): правило CHECKLIST (ручной заголовок или первый непустой пункт) в AC, тот же дебаунс, второй писатель не появляется | E9-S4 |
| 7 | Read-only и пределы (AD-35/AD-43/AD-55): неизвестная `schemaVersion` выключает правку; предел — существующий `DOCUMENT_TOO_LARGE` из 524 288, второй константы нет | E9-S2 (read-only), E9-S5 (предел и схема) |
| 8 | Офлайн и доставка (AD-8/AD-30): правка без сети доезжает после reconnect; порядок сессии, один push/один pull, страница+курсор одной транзакцией не переставляются; чужой `epoch` не применяется | E9-S5 |
| 9 | Компакция (AD-34 + Q1) не ослабляется: критерий по DV, DS-строка без `acked`, страж delete set на месте, второго критерия нет | E9-S1 (путь персиста), E9-S5 (критерий и DS-строка) |
| 10 | Слои (AD-50): экран — существующий `pages/note-view`; `pages`/`widgets` не импортируют `shared/lib`; `heroui-native`/`StyleSheet.create` — только `shared/ui`; hex — только токены; точечное исключение Steiger с причиной | E9-S2, E9-S3, E9-S4 |
| 11 | Новых зависимостей нет: перестановка — кнопками на существующих примитивах; ни drag-and-drop, ни UI-китов, ни state-менеджеров, ни валидаторов | E9-S3 (и все) |
| 12 | Логи и данные (AD-39): текст пунктов не логируется; в evidence только id, коды, счётчики, размеры | E9-S1…E9-S6 |
| 13 | Неизвестное — `Unsupported` (AD-38), не маппинг: документ вне схемы показывается read-only с причиной, неизвестный код не превращается в известный | E9-S1 (строковый `text`, неизвестное поле), E9-S2 (read-only), E9-S3 (режим), E9-S5 |
| 14 | Не ломать E1–E8: список, корзина, черновики, сессия, prefetch, бюджет, открытая заметка, расписания, occurrence, overlay, workspace; существующие тесты зелёные, переписанные ожидания названы | E9-S1 (тесты формы), E9-S2…E9-S6 |
| 15 | Состав 5–8 стори, каждая самодостаточна и оставляет репозиторий зелёным; forward-ссылок в `depends_on` нет | шесть стори, см. «Порядок реализации и зависимости» |
| 16 | Последняя стори — сквозной сценарий + раздел `[E9]` + отчёт; старые разделы `measurements.md` не переписываются (`git diff --numstat` = 0 удалений) | E9-S6 |
| 17 | Долги названы честно: R7/awareness, вариант B, Q2, долги E4, Q16, поиск, вложения, E2EE, web/PWA, приёмка на устройстве, Node 22.23.4 | Приложение B (и «Вне объёма» каждой стори) |

## Epic E9: инварианты и порядок

**Epic goal.** Дать пунктам чек-листа тот же уровень доверия, что E4 дал тексту: элемент — по контракту,
`text` — живой `Y.Text`, правка — контентным путём с durable-before-send, порядок — это порядок `Y.Array`,
`checked` — с ровно одним авторитетом, заголовок — производная с одним писателем, а предел и неизвестная
схема не превращаются в молчаливую потерю данных.

**Что эпик доказывает и что нет.** Доказывает: пункт записывается и читается ровно по контракту
(`id`/`text`/`checked`, `Y.Text`), документ вне схемы отвергается типизированно, а не «читается пустым»;
пункт можно добавить, переименовать посимвольно и удалить, не пересоздавая его; порядок меняется без
переиспользования `id`; `checked` пишется в один авторитет; заголовок чек-листа объясним и пишется одним
писателем; правка переживает офлайн и переотправляется при подключении; предел документа, read-only по схеме,
чужое поколение и отзыв доступа не обходятся. **Не доказывает:** что сервер принимает эти документы именно
так (валидация серверная и в фикстурах); что два участника могут безопасно переставлять пункты
одновременно (R7 вне объёма; риск назван); что создание `CHECKLIST`-заметки из UI существует; что удаление
пункта когда-либо «подтверждается» (вариант B, контракт 1.2.0); что экран проверен на устройстве.

### Инварианты эпика (действуют на все стори)

1. **Контракт и spine неприкосновенны.** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`,
   `sync-core.json`), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
   `package.json`, `editor-web/`, `scripts/` — без diff. Формы и коды — из контракта.
2. **Форма элемента — контракт.** `id` (immutable ULID) / `text` (`Y.Text`) / `checked` (boolean);
   неизвестные поля запрещены; `id` не переиспользуется; дубликат — отказ целиком.
3. **Одна дверь записи.** Правка пунктов идёт Yjs-транзакцией → `yjs_updates` → `send`; outbox, `CREATE_NOTE`,
   расписания и workspace-операции не участвуют; второго пути записи нет.
4. **Durable before send.** Порядок «строка в `yjs_updates` → `sendUpdate`» не переставляется; «отправлено»
   не основание для `acked`; `acked` ставит только компакция по DV (AD-5, AD-34 + Q1).
5. **Один авторитет `checked`.** Recurring → overlay occurrence; иначе документ. Overlay-путь E7-S4/S7 не
   переписывается, документ в recurring не пишется вовсе.
6. **Один писатель `notes.title`.** Правило CHECKLIST живёт в контентном слое; запись — существующим
   `writeNoteTitle` с дебаунсом 300 мс и `title IS NOT ?`.
7. **Документ вне схемы не «чинится» (AD-38, AD-43).** Строковый `text`, неизвестное поле, неизвестная
   `schemaVersion`, дубликат `id` — типизированный отказ и read-only там, где это видно пользователю.
8. **Пределы не ослабляются.** Одна константа `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288), одно
   измерение (`document/measure.ts`), существующий отказ и существующая полоска.
9. **Схема v7.** Новых таблиц, колонок и миграций нет; `checklist_state` — overlay, а не хранилище;
   `SESSION_SCOPED_TABLES` — те же восемь таблиц.
10. **Порядок AD-30 не переставляется.** Один push/один pull, страница+курсор одной транзакцией; переотправка
    хвоста при подключении — не шаг сессии и не второй триггер.
11. **Поколение и отзыв.** Ответ/правка чужого `epoch` отбрасывается; `ACCESS_REVOKED` отвергает правку до
    кодирования кадра и до записи.
12. **Слои (AD-50).** Запись/чтение — `shared/lib/content`; порт и модель — `entities/note`; действия —
    `features/edit-checklist`; экран — существующий `pages/note-view`; точечное исключение Steiger с причиной.
13. **Новых зависимостей нет.** Перестановка — кнопками; никаких drag-and-drop, UI-китов, state-менеджеров,
    date/email-валидаторов.
14. **Контент не логируется (AD-39).** Только id, коды, счётчики, размеры и `seq`.
15. **Одна стори — один коммит** `feat(E9-S<n>): …`. Нарезка коммитит только документы (`docs(E9): …`).
16. **Не ломать E1–E8.** Существующие тесты зелёные; переписанные ожидания названы с причиной.

### Порядок реализации и зависимости

```text
E9-S1 (элемент items, строгий читатель, дверь записи, durable-before-send, предел)
  └── E9-S2 (порт сессии для CHECKLIST, модель экрана, экран: добавить/править/удалить)
        ├── E9-S3 (перестановка; checked: документ или overlay)
        │     └── E9-S5 (офлайн и переотправка, предел на экране, read-only, epoch/fence, conformance)
        └── E9-S4 (правило заголовка и единственный писатель)
              └── E9-S6 (сквозной сценарий, [E9], отчёт)   ← ждёт также E9-S5
```

Обоснование. S1 — единственное место, где фиксируется форма элемента и появляется дверь записи; без неё
экран писать некуда, а читатель продолжает возвращать пустой текст на контрактный документ. S2 добавляет
порт сессии и экран: до него проверять «добавить/править/удалить» нечем. S3 и S4 не зависят друг от друга:
S3 меняет то, что видит пользователь (порядок и отметку), S4 — производную строки списка (заголовок), и обе
опираются на путь S2. S5 требует S3, потому что проверяет офлайн и пределы на полном наборе действий
(включая перестановку и удаление, дающее DS-строку). S6 — приёмка и числа, последняя по определению.
`depends_on` каждой стори ссылается только на предыдущие; forward-ссылок нет.

Отклонение от предписанного порядка нет: последовательность «путь записи и схема элемента → экран →
перестановка и `checked` → заголовок → офлайн/пределы/read-only/conformance → приёмка» сохранена. Состав —
6 стори (в предписанном диапазоне 5–8); «офлайн, пределы, read-only и conformance» объединены в одну стори,
потому что все четыре проверяются на одном и том же пути записи и одной фикстурой, а их разделение дало бы
три стори без собственного предмета доказательства.

### Риски

1. **Читатель начнёт «терпеть» строковый `text`.** Соблазн оставить `typeof text === 'string' ? text : ''`
   и «дописать Y.Text потом» — это ровно тихая потеря содержимого. Смягчение: инвариант 2/7, типизированный
   отказ, тест «строковый `text` → `CHECKLIST_UNSUPPORTED_TEXT`, документ байт-в-байт прежний».
2. **Пункт пересоздаётся при правке.** «Удалю и вставлю заново» теряет историю `text` и провоцирует
   дубликаты `id`. Смягчение: AC «тот же объект `Y.Map` и `Y.Text` (`===`)», `id`/`checked` неизменны,
   число живых пунктов прежнее.
3. **Перестановка в Yjs не бесплатна.** Пробой на `yjs 13.6.33` подтверждено: `delete` + `insert` того же
   интегрированного `Y.Map` **бросает** `TypeError`, поэтому перестановка возможна только пересозданием
   пункта с тем же `id` и тем же текстом в одной транзакции (Приложение A). Следствие названо: при
   одновременной правке того же пункта другим участником возможны два живых пункта с одним `id` — тогда
   документ отвергается целиком (`CHECKLIST_DUPLICATE_ITEM_ID`, эквивалент `DOCUMENT_SCHEMA_INVALID`), а не
   «первый победил». R7/awareness вне объёма; single-writer путь доказан тестом.
4. **`checked` запишется дважды.** «Отмечу в документе и в overlay, чтобы точно» — два источника правды.
   Смягчение: инвариант 5, режим — одна чистая функция, `Select-String` по overlay-пути не находит Yjs,
   тест «recurring не создаёт строку `yjs_updates`».
5. **Появится второй писатель заголовка.** Экран пишет `notes.title` «для скорости» — список и документ
   разойдутся (AD-26). Смягчение: AC «единственное `UPDATE notes SET title`» и правило только в
   контентном слое.
6. **Вторая константа предела.** «Для чек-листа предел поменьше» — ломает E4-S5 и страж литерала.
   Смягчение: инвариант 8, существующие стражи `limits.test.ts` / `documentLimit.test.ts` /
   `socketFrameCeiling.test.ts` не дублируются.
7. **Второй путь записи «через outbox».** Пункты — контент, а не команда: `SyncCommand` контракта не знает
   типа «правка пункта». Смягчение: AC «ни одной строки `outbox`», `Select-String` по срезу.
8. **Переотправка хвоста как второй триггер сессии.** Соблазн завести новый повод синхронизации ломает
   AD-30. Смягчение: переотправка — порт контентного слоя на уже существующем событии «соединение
   установлено», без нового оркестратора и без нового шага сессии.
9. **Расширение `editor-web` чек-листом.** ProseMirror-схема — `TEXT`-схема; чек-лист в WebView потребовал
   бы второй схемы и второго моста. Смягчение: AC «`editor-web/` без diff», чек-лист — нативные примитивы.
10. **Новый срез ради одного потребителя.** `fsd/insignificant-slice` будет ругаться на
    `features/edit-checklist`. Смягчение: точечное исключение на срез с причиной (прецедент — E7-S5/S7),
    `local/pages-no-shared-lib` не ослабляется.
11. **Числа вместо замера.** «Пунктов немного» — не число. Смягчение: AC S6 требует стенд, дословную
    команду и медиану, а отсутствие числа называет, а не оценивает.
12. **Создание `CHECKLIST`-заметки сочтут частью R6.** Сценарий S6 начинается с заметки из проекта; если
    продукт захочет «новый чек-лист» из UI — это `CREATED_NOTE_TYPE` и отдельная работа. Смягчение:
    Приложение B, п. 1, и явная фраза в § S6.

## Приложение A. Числа и факты, которые эпик не выдумывает

| Что | Значение | Где живёт |
| --- | --- | --- |
| Корень чек-листа | `doc.getArray("items")` | `asyncapi.yaml` → `x-notespaces-protocol.documentSchema.checklist.root` |
| Элемент | `new Y.Map()`: `id` — immutable ULID string, `text` — **`Y.Text`**, `checked` — boolean | там же, `checklist.item` |
| Правило элемента | «Item IDs are never reused. Unknown fields are forbidden in schema v1.» | там же, `checklist.item.rule` |
| Правило recurring | «With recurring schedule, checked is ignored; absent occurrence overlay values read false. With no schedule or one-time schedule, checked is authoritative.» | там же, `checklist.recurringRule` |
| Валидация | «Apply an update to a clone and atomically reject the whole update unless the post-update document has the exact roots/types, unique immutable checklist ULIDs, and valid marks/nodes.» | там же, `validation.rule` |
| Пустой CHECKLIST-документ | `meta` + `title` + `items` (`Y.Array`, `values: []`); `update` и `stateVector` — релизные байты | `fixtures.yaml` → `yjsSchema[1]` |
| Дубликат `id` | `result: DOCUMENT_SCHEMA_INVALID`, `atomic: true`, `duplicateItemId: 01K8E9J6DGNQ4X2ZH4T7W3C5YM` | `fixtures.yaml` → `yjsSchema[2]` |
| `DOCUMENT_SCHEMA_INVALID` | код `ProtocolError` (server→client) и результат трассы фикстуры; в `Problem.code` openapi его **нет** | `asyncapi.yaml` → `components.schemas.ProtocolError.code`, `fixtures.yaml` |
| `Problem.code` (релевантные) | `VALIDATION_FAILED`, `METADATA_CONFLICT`, `PAYLOAD_TOO_LARGE`, `SCHEMA_VERSION_UNSUPPORTED`, `CONFLICT`, `GONE` | `openapi.yaml` → `components.schemas.Problem.code` |
| `Occurrence.checklistState` | объект `ULID → boolean`; обязателен ⇔ `noteType = CHECKLIST` и `scheduleKind = RECURRING` | `openapi.yaml` → `Occurrence.allOf` |
| `OccurrenceMutableFields` | `status` (`ACTIVE`/`SKIPPED`), `checklistState`; `minProperties: 1` | `openapi.yaml` |
| `CreateNoteRequest.type` | `TEXT` \| `CHECKLIST` (клиент создаёт только `TEXT`: `CREATED_NOTE_TYPE`) | `openapi.yaml`; `src/shared/lib/sync/notes.ts:57` |
| ULID | 26 символов, `^[0-9A-HJKMNP-TV-Z]{26}$` | `src/shared/lib/core/ulid.ts:23,33` |
| Схема документа | 1 | `DOCUMENT_SCHEMA_VERSION`, `asyncapi.yaml` → `documentSchema.schemaVersion` |
| Схема клиента | v7 (`MIGRATIONS` = `0001…0007`, +`index.ts`, +`migrate.ts`; последняя — `0007_occurrences`) | `src/shared/lib/storage/migrations/index.ts:39` |
| `SESSION_SCOPED_TABLES` | 8 таблиц: `notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`, `outbox`, `access_revocations`, `schedules`, `occurrences` | `src/shared/lib/session/wipe.ts:41–50` |
| Лимиты контента | документ `524 288`, апдейт `921 600`, кадр `1 048 576`, awareness `16 384` | `sync-core.json`, `PROTOCOL_LIMITS` (`src/protocol/limits.ts`) |
| Коды чтения чек-листа | `CHECKLIST_UNSUPPORTED_ITEM`, `CHECKLIST_DUPLICATE_ITEM_ID` | `src/shared/lib/content/checklist/read.ts:47–52` |
| Отказ предела | `DOCUMENT_TOO_LARGE` + `limitBytes`; полоска `note-view-document-too-large` | `noteSession.ts:101–144`, `noteViewState.ts:216` |
| Дебаунс заголовка | `300` мс | `TITLE_DEBOUNCE_MS`, `src/shared/config/content.ts:108` |
| Заголовок — одна запись | `UPDATE notes SET title = ? WHERE id = ? AND title IS NOT ?` | `titleWriter.ts:43–45` |
| Предел кадра в `send` | `1 048 576` | `src/protocol/__tests__/limits.test.ts:50–55` |
| Baseline нарезки | `272052c09c40ab23ad8b92c0d6f45fe75fd31bb0` | `git rev-parse HEAD` |
| Стенд | Windows, PowerShell 5.1.26100.9444; Node `v22.23.4`; npm `10.9.9`; `yjs 13.6.33` | `node -v`, `npm -v`, `node_modules` (расхождение с Node 24.x спины названо) |

**Проба формы элемента (2026-11-16, этот стенд, `yjs 13.6.33`, без сети):**

| Проба | Результат |
| --- | --- |
| `items.push([Y.Map{id, text: Y.Text('first'), checked}])` → `encodeStateAsUpdate` → `applyUpdate` | элемент читается: `text` — `YText`, значение `"first"`, ключи `id`/`text`/`checked` |
| пустой `Y.Text` в `Y.Map` → раунд-трип | `text` — `YText`, значение `""`, ключи те же (пустой `Y.Text` **не** исчезает) |
| элемент с лишним полем `extra` → раунд-трип | `[...map.keys()]` = `['id','text','checked','extra']` — неизвестное поле **видно** и может быть отвергнуто |
| перестановка: `arr.delete(2,1)` + `arr.insert(0,[тот же Y.Map])` | **`TypeError`**: `Cannot read properties of null (reading 'forEach')` в `YMap._integrate`; то же в одной транзакции — тот же отказ |
| перестановка пересозданием: новый `Y.Map` с тем же `id`, новым `Y.Text(того же текста)`, тем же `checked`, затем удаление старого | порядок изменился, `id`/`text`/`checked` сохранены, после раунд-трипа результат тот же |

Смысл пробы: перестановка **не** может «перенести» интегрированный `Y.Map` — только пересоздать пункт с тем
же `id`. Это ограничение формата Yjs, а не выбор клиента, и оно названо в S3 и в рисках (п. 3).

## Приложение B. Что остаётся вне объёма

Каждый пункт назван с причиной, а не умолчанием.

1. **Создание `CHECKLIST`-заметки из UI (R8-поверхность, не R6).** `CREATED_NOTE_TYPE = 'TEXT'`
   (`src/shared/lib/sync/notes.ts:57`), `writeInitialSnapshotInTransaction` вызывается только для `TEXT`
   (`document/create.ts:38`), кнопка создания одна (`features/create-note`). Контракт `CreateNoteRequest.type`
   допускает `CHECKLIST`, поэтому работа возможна — но это создание заметки, а не редактор пунктов, и она
   меняет поведение E6. Следствие для этого эпика: сценарий S6 начинается с `CHECKLIST`-заметки, пришедшей
   в проект (pull/фикстура), и это названо в его AC.
2. **R7 — совместное редактирование и awareness.** Протокол поддерживает, UI не делается. Для чек-листа это
   означает названный риск перестановки: два участника, переставляющие один пункт, могут создать два живых
   пункта с одним `id`; документ тогда отвергается целиком (AD-38/AD-43, `CHECKLIST_DUPLICATE_ITEM_ID`), а не
   «первый победил». Ни одной строки awareness-UI эпик не добавляет.
3. **Вариант B — durable delete set (контракт 1.2.0).** Удаление пункта в Yjs не подтверждается: DS-строка
   живёт `acked = 0` до смены generation (AD-34 + Q1). Переотправка хвоста (S5) доставляет байты, но не
   является подтверждением: `acked` ставит только DV. Требуется payload `DURABLE_STATE_VECTOR` из 1.2.0 —
   эпик его не вводит.
4. **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Уровень поколений и объёма документа
   (AD-35), а не пунктов; в клиенте нет ни строки, которая бы её изображала.
5. **Долги E4, которые эпик не закрывает:** исход применения апдейта в мосте (`applyState` теряет
   типизированный отказ) и цена проверки предела документа (полное кодирование на каждую правку). Второй
   названный здесь: правка чек-листа платит ту же цену измерения (`document/measure.ts`), и эпик её
   **не** оптимизирует — это отдельное решение (инкрементальный учёт размера), названное в `measure.ts:21–27`.
6. **Уборка Q16-хвоста** (`transport.ts`, пакеты шаблона) — отдельная работа перед следующим нативным
   релизом; правка `transport.ts` запрещена границей эпика.
7. **Поиск, вложения (R15), E2EE, web/PWA.** Deferred спины: поиск — вместе с индексацией, вложения —
   parent AD-16, E2EE — отдельная архитектура ключей, web/PWA — отдельный репозиторий.
8. **Приёмка на устройстве и эмуляторе.** E9 доказывается на хосте, настоящем `Y.Doc`, настоящей SQLite и
   `FakeTransport`; в доказательствах нет ни одного кадра, жеста и таймера устройства. Клавиатура и ввод на
   устройстве (в том числе IME для кириллицы) не проверяются.
9. **Node 22.23.4 против 24.x спины.** Все прогоны и числа сняты на том же стенде, что § `[E6]`, `[E7]`,
   `[E8]` (Node `v22.23.4`, npm `10.9.9`), тогда как спина закрепляет Node 24.x (минимум 24.3). Расхождение
   названо, а не исправлено: смена Node — отдельное решение и не входит в нарезку.
10. **Undo/redo пунктов.** `prosemirror-history`/`Y.UndoManager` — отдельное решение (E4, OQ3). Отмена
    правки пункта сегодня — ручная правка текста.
11. **Вложенные пункты, чек-лист внутри текста, чекбоксы в WebView.** Контракт `items` плоский; `editor-web`
    остаётся схемой `TEXT` (AR8).
12. **Массовые операции** («отметить всё», «удалить отмеченные», «переставить все») — контракт 1.1.0 их не
    описывает, а UI без нужды не расширяется.
13. **Логирование содержимого** (текста пунктов, `checklistState`, payload, base64) — запрещено AD-39.
14. **Второй лимит для чек-листа.** «Пунктов не больше N» — числа в контракте нет, а придуманный предел
    ломал бы E4-S5 и страж литерала. Предел один: документ 524 288.

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждый FR1–FR10 покрыт хотя бы одной стори | Да: FR Coverage Map, пустых ячеек нет |
| NFR1–NFR11 покрыты | Да: гейты, тесты без сети, границы, числа, схема, слои, стенд, честность — в AC каждой стори |
| AR1–AR12 покрыты | Да: таблица покрытия AR |
| Каждое обязательное решение 1–17 попало в стори | Да: таблица «Обязательные решения → стори», пустых ячеек нет |
| Нет forward-зависимостей | Да: S1 → S2 → {S3 → S5, S4}; {S4, S5} → S6; `depends_on` ссылается только на предыдущие |
| S1 — фундамент и не оставляет «полу-чек-лист» | Да: форма элемента и дверь записи появляются до экрана |
| Каждая стори самодостаточна и оставляет репозиторий зелёным | Да: свои AC, файлы, команды; движок проверяется отдельно, экран приходит со своим состоянием |
| AC не ослаблены против спины и контракта | Да: `Y.Text`, неизвестные поля, дубликат `id`, immutable ULID, авторитет `checked`, предел, read-only, `epoch`, fence, `acked` только по DV |
| Числа совпадают с контрактом/спиной/стендом | Да: 524 288 / 921 600 / 1 048 576 / 16 384 / 26 / 1 / v7 / 300; новых чисел нет |
| Объём не шире контракта 1.1.0 | Да: `items`, `checklistState`, `DocumentSchema` контракта; создание CHECKLIST-заметки, awareness и массовые операции названы вне объёма |
| Новых зависимостей и правок контракта нет | Да: AR10, инвариант 1 |
| Старые ожидания, которые обязаны измениться, названы | Да: `yjsSchemaFixtures.test.ts` (`addItem` пишет строку), `content/checklist/__tests__/read.test.ts`, `entities/occurrence/model/__tests__/{occurrenceChecklist,occurrenceChecklistView}.test.ts`, `features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts`, `noteViewState` (новый режим), `titleWriter` (единая точка `resolveNoteTitle`), `steiger.config.ts` (точечное исключение) |
| Epic independence | Да: E9 не требует следующих эпиков; E1–E8 после него работают без изменений |
| Никакого кода в нарезке | Да: только `epics.md` и шесть файлов стори |
| UX | UX-контракта нет; UX-DR не выводятся; экраны описаны состояниями и `testID`, а не макетами |
| Долги названы честно | Да: Приложение B, пункты 1–14 (R7/awareness, вариант B, Q2, долги E4, Q16, поиск/вложения/E2EE/web, устройство, Node 22.23.4, undo/redo, вложенные пункты, массовые операции, логи, второй лимит) и создание CHECKLIST-заметки |

Меню шага 4 взято как **C** (автономный режим задачи). `workflow.on_complete` пуст. Следующий навык по
каталогу — `bmad-sprint-planning`; эта нарезка его не запускает.
