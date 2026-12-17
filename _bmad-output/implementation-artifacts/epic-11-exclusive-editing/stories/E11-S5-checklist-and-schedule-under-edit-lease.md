---
story: E11-S5
epic: E11
title: "Чек-лист и расписание под правом; occurrence вне права"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S4]
external_dependencies:
  - "contract 2.0.0 editContexts / schedule / occurrence semantics (pinned in E11-S1)"
  - "backend schedule and sync-push editContexts implementation (backend working tree)"
ad: [AD-20, AD-21, AD-30, AD-48, AD-49, AD-50, AD-56, AD-57]
requirements: [FR6, FR11, NFR1, NFR2, NFR3, NFR4, NFR5, NFR7, NFR8, NFR9, NFR10, NFR12, AR1, AR3, AR6, AR7, AR8, AR11, AR12, AR13, AR15, UX-DR4, UX-DR5, UX-DR9, UX-DR10, UX-DR11, UX-DR12, UX-DR13, UX-DR14, UX-DR15, UX-DR18]
---

# E11-S5 — Чек-лист и расписание под правом; occurrence вне права

## Цель

Закрыть все оставшиеся пути записи заметки: правки пунктов, отметок и порядка чек-листа и правки расписания (`PUT_SCHEDULE`/`DELETE_SCHEDULE`) доступны только в режиме редактирования с подтверждённым правом/fence и уходят через уже существующие durable/save-механизмы. В просмотре чек-лист и расписание только читаются; контролы не рендерятся. Сессия редактирования переживает переход в существующее вложенное расписание и обратно. Отметка occurrence конкретного дня (`PATCH_OCCURRENCE`) остаётся отдельным агрегатом, не требует права заметки и доступна из календаря/расписания даже во время чужой редакции.

## User story

Как участник NoteSpaces, я хочу, чтобы в просмотре я мог читать чек-лист и расписание, но не мог их менять, а в редакции — менять их в той же сессии и под тем же правом, что и текст; при этом отметка «выполнено» в календаре должна работать, даже если заметку сейчас редактирует другой человек.

## Зависимости

**Внутренние:** E11-S4 — сохранённая версия/save-пакет, режим редактирования и право. **Внешние:** контракт `2.0.0` editContexts/schedule/occurrence и backend sync-push/schedule реализация в рабочем дереве.

### Внешняя зависимость

Контракт `2.0.0`: `PUT /v2/notes/{noteId}/schedule`/`DELETE` требуют `X-Edit-Session`/`X-Edit-Fence`; `POST /v2/sync/push` принимает `editContexts` вне неизменяемого тела команд; `PATCH /v2/occurrences/{occurrenceId}` не lease-gated. Backend schedule/push/occurrence реализация в рабочем дереве — внешняя предпосылка.

## Acceptance Criteria

### AC1 — Чек-лист: просмотр только читает, редакция пишет под правом

**Given** заметка `CHECKLIST` в просмотре,
**When** экран/расписание открыты,
**Then** строки, текст, отметки и порядок читаются; поля текста, добавление, удаление, перестановка, переключатели отметок и меню действий не рендерятся (не только disabled); пустой чек-лист без кнопки добавления; `note-checklist-*` id списка/строк сохранены, редакторских id действий нет.
**Given** заметка в `editing` с подтверждённым grant/fence,
**When** пользователь правит пункт/текст/отметку/порядок,
**Then** мутация идёт через существующую единственную дверь контентного слоя (`commitChecklistMutation`/`commitLocalUpdate`-путь), сохраняется в `yjs_updates` durable и публикуется только save-пакетом S4; никакого прямого `sendUpdate`/SYNC-кадра нет; без `editing`+grant мутация невозможна (`{ ok:false }`/недоступное действие), в tail/документ/сеть ничего не попадает.
**And** прежние доменные причины недоступности действий (неподдерживаемая схема/overlay/нет права/предел) сохраняются; число клиентов/awareness в доступность не входит (окончательное удаление peer-поля — S8; S5 не передаёт peer/awareness как условие); авторитет `checked` по AD-49 не переписывается: `RECURRING` читает/пишет overlay occurrence, иначе — документ.
**And** в редакции `TEXT`/`CHECKLIST` дата/расписание остаются ровно в одном входе (S2); переход в расписание из активной редакции возможен.

### AC2 — Экран расписания: просмотр и активная редакция

**Given** экран расписания открыт из просмотра (активной сессии редактирования нет),
**When** он показывает расписание заметки,
**Then** расписание только читается: сводка, даты и occurrence отображаются; контролы назначения, правки, удаления, сохранения и отмены скрыты (не disabled); кнопки «Редактировать» на экране расписания нет; `Back` возвращает в заметку; существующие `testID`/шапка сохраняются.
**Given** экран расписания открыт из активной сессии редактирования (`editing`, grant/fence действительны),
**When** пользователь правит/назначает/удаляет расписание,
**Then** контролы доступны и работают в той же сессии с тем же `editSessionId`/`fence`; запись идёт через существующий outbox-путь `PUT_SCHEDULE`/`DELETE_SCHEDULE` (или существующий путь экрана) и подчиняется AC3; «Назад» возвращает в заметку и не завершает сессию, право/сокет/локальная сессия сохраняются; «Готово» на заметке завершает сессию и сохраняет/отпускает право.
**And** переход note → schedule → note не освобождает lease, не закрывает сокет и не сбрасывает `editSessionId`; если навигационный стек размонтирует экран заметки, сессия живёт у владельца выше экрана/в note-level контроллере и не теряется; новых экранов/маршрутов/кнопки «Редактировать» на расписании не появляется.
**And** в офлайн-черновике/без подтверждённого grant расписание открывается только для чтения (контролы скрыты), т.к. запись расписания требует права/fence; текстовый/чек-лист черновик это не отменяет (S7).

### AC3 — Запись расписания с `editContexts`

**Given** активная сессия редактирования и команда `PUT_SCHEDULE`/`DELETE_SCHEDULE` в outbox,
**When** sync push отправляет команды,
**Then** запрос `POST /v2/sync/push` содержит `editContexts` с записью `{ noteId, editSessionId, fence }` для затронутой заметки; `editContexts` — отдельное поле запроса, не часть `SyncCommand`/`payload_json`/байтов команды; байты команды не меняются (AD-29); запросы без активного grant/fence не отправляют schedule-команды (команда остаётся, не считается сохранённой).
**And** при ответе `REJECTED` с lease-кодом (`LEASE_NOT_HELD`/`LEASE_EXPIRED`/`LEASE_RELEASED`/`LEASE_STALE_FENCE`/`LEASE_BUSY`/`LEASE_NOT_HELD` и т.п.) сервер не меняет состояние и idempotency-ledger; клиент не применяет изменение как сохранённое, показывает типизированный отказ/статус, не ретраит автоматически; после нового явного acquire команда может быть переотправлена с новым контекстом и теми же байтами; при `CONFLICT` действует существующий AD-31 (парковка/явная резолюция), при `APPLIED` — существующий путь проекции.
**And** `Command`-id/`payload`/retry-identity сохраняются; `editContexts` не попадает в `raw_json`/логи; `PATCH_OCCURRENCE` в `editContexts` не добавляется.

### AC4 — Occurrence вне права заметки

**Given** заметка занята другим редактором (lease busy) или открыта в просмотре,
**When** пользователь отмечает/пропускает/корректирует occurrence конкретного дня в календаре или в расписании,
**Then** действие доступно как отдельный агрегат R12/AD-49: `PATCH_OCCURRENCE` уходит существующим outbox-путём со своей версией occurrence и не требует lease/fence заметки, не получает `editContexts`, не блокируется правом заметки; серверное право заметки на этот путь не распространяется.
**And** внутри заметки в просмотре переключатели/отметки пунктов недоступны (AC1); в календаре/расписании occurrence-действия (включая skip/return/отметку) остаются; `PATCH_OCCURRENCE` не может менять заметку/расписание; экранные действия occurrence не маскируются под редактирование заметки.
**And** существующая авторитетность `checked` (AD-20/AD-49) и пути `entities/occurrence`/`features/skip-occurrence`/calendar не ломаются; удаление/restore/generation не меняют границу occurrence.

### AC5 — Защита от обходных путей и совместимость

**Given** все пути записи заметки,
**Then** ни один из них (REST schedule, sync schedule commands, checklist mutations, content save, editor bridge) не обходит проверку режима/права; REST-пути расписания, если вызываются, передают `X-Edit-Session`/`X-Edit-Fence`; клиент не вызывает retired `/v1` note-пути; в просмотре/техническом read-only ни один контрол записи не смонтирован.
**And** старые тесты/стражи `checklistBoundary`, `checklistAuthority`, `scheduleBoundary`, `occurrenceBoundary`, `push`/`scheduleCommands` обновлены явно: новые ожидания — режим/право/editContexts/отсутствие контролов, старые правила не ослаблены; `pages`/`widgets` не импортируют `shared/lib`.

### AC6 — Тесты, стражи и гейты

**Given** S5,
**Then** тесты без сети/рендерера доказывают: в просмотре чек-лист/расписание только читаются (композиционные стражи/модель); в редакции мутации чек-листа идут durable-tail/save-пакет и требуют grant; расписание read-only без сессии и доступно в сессии; сессия/сокет/lease переживают переход в расписание и обратно; `POST /v2/sync/push` для `PUT_SCHEDULE`/`DELETE_SCHEDULE` содержит корректный `editContexts` и не меняет байты команд; `REJECTED` lease не применяет изменение и не ретраится автоматически; `PATCH_OCCURRENCE` не требует lease/`editContexts` и работает при чужом lease; `checked`-авторитет не тронут; повторный/неизвестный код — типизированно.
**And** обновлены/добавлены тесты `src/shared/lib/content/checklist/__tests__/*`, `src/entities/note/model/__tests__/{useChecklistEditor,checklistEditorState,noteSession}.test.ts`, `src/features/edit-checklist/model/__tests__/*`, `src/shared/lib/sync/__tests__/{push,scheduleCommands,occurrenceCommands}.test.ts`, `src/pages/note-schedule/**`, `src/test/__tests__/{checklistBoundary,checklistAuthorityBoundary,scheduleBoundary,occurrenceBoundary,notePageComposition,englishCopyBoundary}.test.ts`; переписанные ожидания названы с причиной.
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; на устройстве/эмуляторе проверены чек-лист/расписание в просмотре и редакции, переход в расписание без завершения сессии, запись расписания под правом, occurrence в календаре при занятой заметке.

## Файлы/пути

- `src/pages/note-view/ui/NoteViewPage.tsx`, `src/pages/note-view/model/noteViewState.ts` — контролы чек-листа только при `editing`+grant; read-only строки в просмотре; состояние сессии для перехода в расписание.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — режимы просмотра/активной сессии, скрытие контролов, `Back` без завершения, использование сессии/права из note-level владельца; `src/features/edit-schedule/*` — действия только при активном grant/fence; (новых маршрутов/экранов нет).
- `src/entities/note/model/noteSession.ts`, `useOpenNote.ts`, `editSessionState.ts` — активный контекст сессии (`noteId`, `editSessionId`, `fence`) для чек-листа/расписания, сохранение сессии при переходе в расписание, отказ записи без grant.
- `src/entities/note/model/{checklistEditorState,useChecklistEditor}.ts`, `src/entities/note/ui/{ChecklistEditor,ChecklistItemRow}.tsx`, `src/features/edit-checklist/*` — доступность по режиму/праву + доменные причины; без peer/awareness-условия в новом коде (окончательное удаление — S8).
- `src/shared/lib/content/checklist/{edit,write,read}.ts` — путь записи без отправки по одному, подчинение save-пакету/праву; `src/shared/lib/content/index.ts`.
- `src/shared/lib/sync/schedules.ts`, `push.ts`, `src/shared/api/client.ts`/`types.ts` — `editContexts` в `PushSyncCommandsInput`/`POST /v2/sync/push`, отбор schedule-команд по активному контексту, типизированная обработка lease-отказов; `src/shared/lib/sync/occurrences.ts`, `src/features/skip-occurrence/*`, `src/pages/calendar/*` — occurrence без lease/`editContexts` (проверка/при необходимости сохранение поведения).
- `src/shared/config/copy.ts` — только новые ключи, если нужны для статусов расписания/чек-листа (не дублировать существующие).
- Тесты: перечислены в AC6; плюс `src/test/__tests__/epic11*` при необходимости.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/checklist
npx vitest run src/shared/lib/sync
npx vitest run src/entities/note/model
npx vitest run src/pages/note-schedule
npx vitest run src/test/__tests__/checklistBoundary.test.ts
npx vitest run src/test/__tests__/checklistAuthorityBoundary.test.ts
npx vitest run src/test/__tests__/scheduleBoundary.test.ts
npx vitest run src/test/__tests__/occurrenceBoundary.test.ts
npx vitest run
npm run ci
```

Ключевые пробы:

```text
npx vitest run src/shared/lib/sync/__tests__/scheduleCommands.test.ts src/shared/lib/sync/__tests__/push.test.ts --reporter=verbose
Select-String -Path src\shared\lib\sync\schedules.ts,src\shared\lib\sync\push.ts,src\shared\api\client.ts -Pattern "editContexts|editSessionId|fence"
Select-String -Path src\shared\lib\sync\occurrences.ts,src\shared\lib\sync\push.ts -Pattern "PATCH_OCCURRENCE|editContexts"
Get-ChildItem -Recurse src\pages\note-schedule,src\pages\note-view -Include *.tsx,*.ts | Select-String -Pattern "EditScheduleButton|note-checklist-item-add|note-view-edit"
```

Вторая команда: `editContexts` только у note-scoped schedule команд; третья: `PATCH_OCCURRENCE` не получает `editContexts`; четвёртая: в просмотре нет контролов. На устройстве: чек-лист/расписание в просмотре, вход в редакцию, переход в расписание и обратно, запись, occurrence в календаре при занятой заметке.

## Границы стори и промежуточное состояние

- **Входит:** чек-лист и расписание под режимом/правом, сессия через расписание, `editContexts` для schedule-команд, occurrence вне lease, обновление стражей/тестов.
- **Не входит:** снятие peer/awareness-политики и E10-тестов (S8); save-пакет/статусы (S4, уже есть); создание/удаление (S6); офлайн-черновик/копия/миграция (S7); новые экраны/маршруты.
- **Промежуточное состояние:** после S5 все доменные записи заметки под правом; офлайн-черновик/копия и создание/удаление ещё впереди (S6–S7); peer-политика в коде/тестах может оставаться до S8, но новые пути её не используют. В отчёте стори указать.

## Вне объёма

Backend/контракт/архитектура/PRD/UI-спеки/proposal; новые экраны/маршруты/таббар; новые зависимости; изменение правил повторений/схемы расписания/содержимого экрана расписания сверх режимов; серверный черновик/история/merge; возврат совместной правки; блокировка occurrence правом заметки; peer/awareness-политика.

## Ссылки на AD

- **AD-49** — occurrence отдельный агрегат, `PATCH_OCCURRENCE` вне lease; `PUT/DELETE_SCHEDULE` и checklist под правом; авторитет `checked` по режиму.
- **AD-56** — право покрывает пункты/отметки/порядок/расписание; проверка на каждом пути.
- **AD-57** — запись только в редакции с grant/fence; просмотр только читает.
- **AD-20/AD-21** — авторитет `checked` и версия расписания в агрегате заметки.
- **AD-30/AD-48** — outbox-команды и порядок; lease-контекст вне тела команд.
- **AD-50** — границы FSD, публичные API, без импорта движков страницами.

## Задачи (чеклист)

- [x] Убедиться, что контролы чек-листа/расписания монтируются только в `editing` с grant; в просмотре — read-only; пустой чек-лист без добавления.
- [x] Обеспечить сохранение активной сессии/права/сокета при переходе note↔schedule и read-only расписания без сессии; кнопки Edit на расписании нет.
- [x] Провести запись расписания через `PUT_SCHEDULE`/`DELETE_SCHEDULE` с `editContexts` в sync push; не менять байты команд; обработать lease-отказы без ретрая/ложного сохранения.
- [x] Оставить `PATCH_OCCURRENCE` вне lease/`editContexts`; проверить occurrence-действия в календаре/расписании при чужой редакции.
- [x] Проверить/обновить путь чек-листа: durable-tail → save-пакет, только под grant; доменные причины и авторитет `checked` не тронуты.
- [x] Обновить/добавить тесты и стражи; переписанные ожидания — в отчёт.
- [x] Гейты 0; в логах/evidence нет контента/base64.
- [ ] Ручная проверка на устройстве/эмуляторе: вид/редакция чек-листа и расписания, переход note↔schedule, occurrence при чужой редакции.
- [ ] Коммит `feat(E11-S5): …` (делает разработчик).

## Implementation Notes (E11-S5)

**Статус.** Локальная реализация S5 завершена; `npm run ci` зелёный. Статус — `review`:
ручная проверка на устройстве/эмуляторе не выполнялась, коммит не создан.

- Чек-лист: `noteSession.runChecklistCommit` требует `editing` + подтверждённый grant/fence,
  иначе возвращает типизированный `EDIT_REQUIRED` до `Y.Doc`/tail/сети; схема v2 сохраняет
  доменный `SCHEMA_UNSUPPORTED`. `checked`/overlay/схема/предел не менялись.
- `checklistMembers`/`peerCount` больше не передаётся как условие доступности перестановки:
  страница не передаёт presence в модель, а порт не кладёт `reorder` в мутацию. Модель
  чек-листа сохраняет прежние поля для S8, но продуктовая дверь решает по праву/режиму.
- Расписание: контролы создания/правки/удаления/формы/сохранения/резолва монтируются только
  при активном edit context заметки; без него экран read-only и кнопки Edit нет. Страница
  расписания не завершает сессию и не освобождает право; сессия/сокет остаются у note-view.
- `PUT_SCHEDULE`/`DELETE_SCHEDULE` уходят в `POST /v2/sync/push` с отдельным `editContexts`
  (ровно `noteId`, `editSessionId`, `fence`), собранным из активного grant; тело команд
  остаётся побайтово неизменным. Без контекста команда не отправляется и остаётся `PENDING`.
  Lease-отказ (`LEASE_*`) возвращает команду в `PENDING` без каскада и без ложного
  `APPLIED`; после нового явного acquire она уходит с тем же `payload_json` и новым
  контекстом. `PATCH_OCCURRENCE` идёт без `editContexts` и вне lease.
- Тесты: `push.test.ts` (editContexts, отсутствие контекста, occurrence без контекста,
  lease-reject → PENDING), `noteSession.test.ts` (запрет пунктов без редакции, регистрация/
  снятие активного контекста), `scheduleScreenState.test.ts` (скрытие контролов),
  `scheduleBoundary.test.ts` (нет Edit/finish на расписании); обновлены прежние ожидания
  E10-границ: `checklistPeers` больше не передаётся страницей, peer больше не блокирует
  перестановку в порту. E9/E7 сценарные harness'ы входят в подтверждённую редакцию/дают
  тестовый edit context.
- Проверки: `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — exit 0; 272 test files / 3813 tests. Evidence:
  `_bmad-output/implementation-artifacts/evidence/E11-S5-gates.txt`.
- Остатки: ручная приёмка на устройстве/эмуляторе; commit публикации backend-контракта 2.0.0;
  коммит стори. S6–S8 не входят в S5.
