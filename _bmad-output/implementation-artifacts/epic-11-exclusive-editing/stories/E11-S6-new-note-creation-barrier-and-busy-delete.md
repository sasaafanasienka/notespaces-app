---
story: E11-S6
epic: E11
title: "Новая заметка: редактирование, барьер первой версии и отказ удаления"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S5]
external_dependencies:
  - "contract 2.0.0 first-saved-version / CREATING / NOTE_BUSY semantics (pinned in E11-S1)"
  - "backend create-note / complete-note-creation / delete-busy implementation (backend working tree)"
ad: [AD-13, AD-14, AD-28, AD-48, AD-56, AD-57, AD-58, AD-59]
requirements: [FR7, FR8, FR11, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR12, AR1, AR3, AR7, AR8, AR11, AR13, AR15, UX-DR7, UX-DR8, UX-DR9, UX-DR10, UX-DR12, UX-DR13, UX-DR15]
---

# E11-S6 — Новая заметка: редактирование, барьер первой версии и отказ удаления

## Цель

Дать новой заметке правильный жизненный цикл: у создателя она сразу открывается в редактировании; онлайн- и офлайн-создание проходят общий барьер `CREATING` → первая сохранённая версия (`POST /v2/notes/{noteId}/first-saved-version`) → атомарно `READY` + право создателя. До первой версии другие участники не видят, не занимают, не меняют и не удаляют заметку; после неё создатель держит обычный lease до завершения. Удаление заметки при активном праве отклоняется сервером (`NOTE_BUSY`): карточка/строка не исчезает, показывается понятный отказ; отклонённая офлайн-команда удаления не скрывает заметку.

## User story

Как автор новой заметки, я хочу с первого момента писать в неё, не дожидаясь сети и не рискуя, что кто-то займёт пустой документ раньше меня; а как участник общего workspace я хочу, чтобы попытка удалить заметку, которую сейчас редактируют, честно отклонялась и не приводила к тихой потере строки.

## Зависимости

**Внутренние:** E11-S5 — все доменные пути под правом; до неё используются lease/save/режимы S2–S4. **Внешние:** контракт `2.0.0` first-saved-version/CREATING/NOTE_BUSY и backend create/complete/delete в рабочем дереве.

### Внешняя зависимость

Контракт `2.0.0`: `Note.lifecycle` включает `CREATING`, `POST /v2/workspaces/{workspaceId}/notes`/`CREATE_NOTE` создают скрытую заметку, `POST /v2/notes/{noteId}/first-saved-version` атомарно сохраняет первую версию и выдаёт право создателя, `DELETE_NOTE`/`DELETE /v2/notes/{noteId}` при активном lease дают `NOTE_BUSY`. Backend реализация (`create-note.ts`, `complete-note-creation.ts`, `delete-note.ts`, `exclusive-editing-flow.mjs`) — в рабочем дереве, не изменяется клиентом.

## Acceptance Criteria

### AC1 — Создание открывает редактирование у создателя

**Given** пользователь создаёт заметку (существующий путь `features/create-note` → `createAppCreateNoteController` → `createNote`/`CREATE_NOTE` в outbox; тип создания — существующий `TEXT`; включение создания `CHECKLIST` из UI не входит в стори),
**When** локальный черновик создан и приложение переходит на `NOTE_ROUTE`,
**Then** заметка открывается у создателя сразу в режиме редактирования (не в просмотре): для `TEXT` монтируются редактор и нижняя панель, в шапке `note-view-done`; ввод доступен создателю без обычного acquire, потому что он — владелец первой версии; локальный документ/черновик создаётся сразу (AD-28), `CREATE_NOTE` лежит в outbox, как раньше.
**And** `note.lifecycle = CREATING` не показывается другим в списках/корзине/пулл-уведомлениях; у создателя локальная строка/черновик остаётся доступной, а не исчезает из-за фильтра `READY`; список обновляется после возврата/фокуса.
**And** `CREATE_NOTE` идёт существующим путём через outbox (не заменяется отдельным онлайн-REST-путём); при `DEGRADED`/офлайне создание работает локально, как раньше; новых экранов/маршрутов нет.

### AC2 — Барьер первой версии онлайн и офлайн

**Given** создатель в редактировании новой заметки и сеть доступна,
**When** `CREATE_NOTE` принят сервером (заметка создана как `CREATING`, скрытая от других),
**Then** клиент отправляет первую сохранённую версию `POST /v2/notes/{noteId}/first-saved-version` с `editSessionId`, `requestId` и `update` (base64 текущего локального документа на момент фиксации, включая все накопленные правки); успешный ответ `FirstSavedVersionResult` даёт `note` (`READY`), `lease`, `savedRevision`, `stateVector`, `duplicate`.
**And** после успеха клиент обновляет проекцию (`READY`), принимает выданный lease/fence как обычную активную сессию редактирования, продолжает работу в том же экране; последующие сохранения идут save-пакетом S4 (`baseSavedRevision` из ответа), heartbeat/наблюдение — S3; до завершения право создателя действует; «Готово»/`Назад`/закрытие освобождают его как обычно.
**Given** создание офлайн (или `CREATE_NOTE` ещё не принят),
**Then** заметка остаётся локальным черновиком; на сервере её либо нет, либо она `CREATING` и скрыта; при появлении сети после принятия `CREATE_NOTE` клиент отправляет первую версию со всеми локальными правками, накопленными с момента создания; один и тот же барьер для онлайн- и офлайн-создания; до успеха другие не могут её увидеть/занять/изменить/удалить.
**And** первая версия проходит ту же валидацию схемы/лимитов, что и сохранение; при отказе (схема/лимит/сеть/503/типизированный код) локальный черновик не теряется, `READY` не наступает, создатель может повторить с тем же намерением (идемпотентный `requestId` при повторе того же пакета); `duplicate: true` не создаёт второй lease/вторую первую версию; `NOTE_NOT_READY`/неизвестный код обрабатываются типизированно, без ветвления по `detail`.
**And** создание новой заметки не требует обычного acquire до первой версии и не отправляет `SAVE`-пакет с `baseSavedRevision` для `CREATING`-заметки; после `READY` обычные lease/save пути обязательны.

### AC3 — Другие участники и видимость

**Given** заметка создана офлайн или находится `CREATING`,
**When** другой участник общего workspace синхронизируется/открывает список,
**Then** он не видит заметку до первой сохранённой версии создателя; не может получить на неё lease, писать, удалить или получить тикет; после `READY` заметка появляется в списке/пулле как обычная `READY`, открывается в просмотре (S2), а при активном праве создателя показывает busy и disabled-действие; после освобождения/истечения права создателя другой может запросить право обычным путём.
**And** создатель после первой версии не получает второй lease/второй fence; его `editSessionId`/fence из `FirstSavedVersionResult` используются в heartbeat/save/release; идентификатор кадра/команды не пересоздаётся.

### AC4 — Удаление при активном праве: `NOTE_BUSY`

**Given** заметка имеет активное право (редактируется этим или другим клиентом/устройством),
**When** пользователь пытается удалить её из списка/меню/корзины или через офлайн-команду,
**Then** сервер отклоняет удаление типизированно `NOTE_BUSY` (DELETE /v2 или `DELETE_NOTE` в sync push), данные заметки не меняются, строка не становится `TOMBSTONED`; клиент не считает удаление успешным.
**And** UI списка отменяет оптимистичное скрытие/анимацию, карточка/строка остаётся видимой, показывает отказ `COPY.notes.deleteBlockedByEditing` (`This note is being edited. It can be deleted after editing ends.`) с `testID note-delete-blocked` в том же месте, где раньше показывалась ошибка удаления; ошибка доступна скринридеру/не только цветом; меню/кнопка удаления не отключается по числу клиентов/presence; новых тостов/модалок нет.
**And** `NOTE_BUSY` терминален и не ретраится автоматически; после завершения редактирования (release/expiry) повторное удаление работает как раньше (deleter не обязан держать право); при удалении заметки сервер продвигает generation/закрывает право по существующим правилам.
**Given** `DELETE_NOTE` уже поставлен в outbox офлайн и позже sync push вернул `REJECTED` с `NOTE_BUSY`,
**Then** заметка не скрывается тихо/не исчезает из проекции и списка; отклонённая команда не ретраится; состояние/ошибка отказа показывается в списке в том же месте (`note-delete-blocked`), строка остаётся; для затронутой заметки не создаётся ложного «удалено».

### AC5 — Отказы и статусы других команд удаления/восстановления

**Given** офлайн-команды `DELETE_NOTE`/`RESTORE_NOTE` и существующие состояния корзины,
**When** приходит `REJECTED`/`CONFLICT`/`GONE`/`ACCESS_REVOKED`/неизвестный код,
**Then** поведение существующих кодов сохраняется (conflict → обновление версии/повтор пользователем; gone → очистка по AD-46; access revoked → AD-32; неизвестный — `Unsupported`), а новый `NOTE_BUSY` добавляется в типизированную классификацию и не маскируется под общую ошибку/успех; статус «не сохранено»/подпись строки остаются честными.
**And** `CREATE_NOTE`/`FIRST_VERSION` отказы не превращают локальный черновик в удалённый/скрытый; проекция и локальный черновик согласованы (AD-28), `notes.title`/список не показывают пустую заметку другому.

### AC6 — Тесты, стражи и гейты

**Given** S6,
**Then** тесты без сети/рендерера доказывают: новая заметка открывается в редактировании; `CREATING` скрыт от других и не появляется в списке; онлайн/офлайн-создание проходит один барьер через `first-saved-version`; успех даёт `READY`+lease+savedRevision+stateVector и переводит в обычную сессию; отказ первой версии сохраняет черновик и не даёт `READY`; `duplicate` идемпотентен; после первой версии право создателя удерживается/освобождается; `NOTE_BUSY` при активном праве (онлайн/офлайн) сохраняет строку, отменяет оптимистичное скрытие, показывает `notes.deleteBlockedByEditing`/`note-delete-blocked`, не ретраится; после освобождения удаление работает; тип создания/офлайн-создание прежние.
**And** обновлены/добавлены тесты `src/features/create-note/model/__tests__/createNoteState.test.ts`, `src/shared/lib/sync/__tests__/{notesLifecycle,push}.test.ts`, `src/features/delete-note/model/__tests__/deleteNoteState.test.ts`, `src/entities/note/model/__tests__/noteSession.test.ts`, `src/pages/notes-list/**`, `src/test/__tests__/{notesListBoundary,notePageComposition,englishCopyBoundary}.test.ts`, `src/shared/api` тесты `first-saved-version`/`NOTE_BUSY`; переписанные ожидания названы с причиной.
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; на устройстве/эмуляторе проверены создание онлайн/офлайн с перезапуском, скрытость до первой версии, вход создателя в редакцию, отказ удаления занятой заметки и успешное удаление после завершения; в логах нет контента.

## Файлы/пути

- `src/shared/lib/sync/notes.ts` — создание/первая версия/удаление/восстановление: сохранить `CREATE_NOTE` outbox, добавить состояние/операцию первой версии и типизированный `NOTE_BUSY`; `src/shared/lib/sync/push.ts` — обработка `REJECTED NOTE_BUSY` для `DELETE_NOTE`, сохранение строки/статуса; `src/shared/lib/sync/projection.ts`/`changes.ts`/`notes.ts` — `CREATING` скрыт, `READY`/`TOMBSTONED`/`PURGING` как прежде.
- `src/shared/api/endpoints.ts`, `client.ts`, `types.ts` — `POST /v2/notes/{noteId}/first-saved-version`, тип `FirstSavedVersionRequest/Result`; `DELETE`/`NOTE_BUSY` уже в типах ошибок S1.
- `src/features/create-note/model/createNoteState.ts`, `ui/CreateNoteButton.tsx`, `app/providers/AppTabBarHost.tsx` — переход в `NOTE_ROUTE` и режим создания; после `created` заметка открывается в редактировании; никаких новых экранов.
- `src/entities/note/model/editSessionState.ts`, `noteSession.ts`, `useOpenNote.ts` — режим `draft`/`creator`/`first-version`, переход в `editing` с выданным lease; `src/entities/note/index.ts`.
- `src/features/delete-note/model/deleteNoteState.ts`, `ui/DeleteNoteButton.tsx`, `src/pages/notes-list/ui/NotesListPage.tsx`, `src/entities/note/model/notesListState.ts` — отмена оптимистичного скрытия/показ `note-delete-blocked`, отказ из offline-очереди; `src/shared/lib/sync/conflicts.ts`/`notes.ts` — `NOTE_BUSY` в классификации/состоянии; `src/shared/config/copy.ts` — `notes.deleteBlockedByEditing`; `testID note-delete-blocked`.
- Тесты: перечислены в AC6; плюс `src/test/contract` при необходимости (first-saved-version фикстуры/контракт).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/features/create-note
npx vitest run src/features/delete-note
npx vitest run src/shared/lib/sync
npx vitest run src/entities/note/model
npx vitest run src/pages/notes-list
npx vitest run src/test/__tests__/notesListBoundary.test.ts
npx vitest run src/test/__tests__/englishCopyBoundary.test.ts
npx vitest run
npm run ci
```

Ключевые пробы:

```text
npx vitest run src/features/create-note/model/__tests__/createNoteState.test.ts src/shared/lib/sync/__tests__/notesLifecycle.test.ts --reporter=verbose
npx vitest run src/features/delete-note/model/__tests__/deleteNoteState.test.ts src/shared/lib/sync/__tests__/push.test.ts --reporter=verbose
Select-String -Path src\shared\lib\sync\*.ts,src\features\delete-note\**\*.ts,src\pages\notes-list\**\*.tsx -Pattern "NOTE_BUSY|note-delete-blocked|deleteBlockedByEditing"
Select-String -Path src\pages\notes-list\ui\NotesListPage.tsx,src\features\delete-note\ui\DeleteNoteButton.tsx -Pattern "onWillDelete|optimistic|onFailed"
```

Вторая/третья проверяют, что `NOTE_BUSY` не маппится в общую ошибку/успех, а оптимистичное скрытие откатывается; на устройстве: создание онлайн/офлайн, скрытость до первой версии, отказ удаления занятой, успешное удаление после завершения.

## Границы стори и промежуточное состояние

- **Входит:** новая заметка в редактировании у создателя, `CREATING`/first-saved-version/право создателя, онлайн/офлайн-барьер, видимость для других, `NOTE_BUSY`/откат оптимистичного удаления/отклонённая офлайн-очередь, `COPY`/`testID`, тесты.
- **Не входит:** офлайн-черновик существующей заметки/копия при конфликте/миграция 1.1.0 (S7); снятие peer-политики/E10-тестов (S8); создание `CHECKLIST` из UI; новые экраны/маршруты; отдельный серверный copy/merge.
- **Промежуточное состояние:** после S6 новые заметки и удаление работают по новой модели; офлайн-конфликт существующих заметок и миграция старых данных — S7; peer-политика может оставаться в старых тестах/коде до S8. В отчёте стори указать.

## Вне объёма

Backend/контракт/архитектура/PRD/UI-спеки/proposal; новые экраны/маршруты/таббар; новые зависимости; включение создания `CHECKLIST` из UI; изменение правил корзины/retention; серверный черновик/история/merge; возврат совместной правки; peer/awareness-политика.

## Ссылки на AD

- **AD-28 + поправка** — офлайн-создание: локальный документ, `CREATE_NOTE` outbox, `CREATING` скрыт до первой сохранённой версии, без слияния с каноническим.
- **AD-56/AD-57/AD-58** — первая версия и право создателя атомарны; обычный lease после READY; удаление при активном праве отклоняется; отклонённая очередь не скрывает.
- **AD-59/контракт 2.0.0** — `CREATING`, `first-saved-version`, `NOTE_BUSY`, `/v2`.
- **AD-48** — создание через outbox, не отдельный онлайн-путь.
- **AD-13/AD-14** — существующие ограничения создания/ID; новых видов заметок не вводится.

## Задачи (чеклист)

- [x] Перевести создание заметки на барьер: локальный черновик + `CREATE_NOTE`, открытие в редактировании, `first-saved-version` с `editSessionId/requestId/update`, принятие `READY`+lease+savedRevision+stateVector, переход в обычную сессию.
- [x] Скрыть `CREATING` от других в проекции/списках/поиске/тикетах/lease; создатель сохраняет локальную строку; обработать `READY` после успеха.
- [x] Реализовать типизированный `NOTE_BUSY`: не применять удаление, показывать `note-delete-blocked`/`COPY.notes.deleteBlockedByEditing`, не ретраить; отклонённая offline-очередь `DELETE_NOTE` не скрывает строку (оптимистичная exit-анимация не отменяется до ответа сервера — строка возвращается после прогона push).
- [x] Сохранить существующие коды/поведение удаления/восстановления/корзины; после release/expiry удаление работает как раньше.
- [x] Добавить/обновить тесты создания/первой версии/удаления/офлайн-очереди/копий/стражей; переписанные ожидания — в отчёт.
- [x] Гейты 0; в логах/evidence нет контента/base64.
- [ ] Ручная проверка на устройстве/эмуляторе: создание онлайн/офлайн с перезапуском, скрытость до первой версии, отказ удаления, удаление после завершения.
- [ ] Коммит `feat(E11-S6): …` (делает разработчик).

## Implementation Notes (E11-S6)

**Статус.** Локальная реализация S6 завершена; `npm run ci` зелёный. Статус — `review`:
ручная проверка на устройстве/эмуляторе не выполнялась, коммит не создан.

- API: добавлен `POST /v2/notes/{noteId}/first-saved-version` (`saveFirstNoteVersion`) с
  точным телом `editSessionId/requestId/update` и строгим разбором
  `FirstSavedVersionResult` (READY-note, lease, savedRevision, stateVector, duplicate);
  типизированные `NOTE_NOT_READY`/problem-коды не ретраятся на уровне HTTP.
- Создатель: `readDraftNote`/`useOpenNote` считают создателя новой заметки
  редактирующим черновиком; `noteSession` входит в `draft`, монтирует редактор/Done через
  `interactive = canInput(edit)`, не вызывает acquire и не шлёт `SAVE` до READY.
- Барьер: `prepareFirstNoteVersion` кодирует полный локальный `Y.Doc` (схема v1, лимиты
  документа/base64/update) и `completeFirstNoteVersion` отправляет его; успех durable
  пишет READY-проекцию, `savedRevision` и принимает lease/fence, после чего сессия
  продолжает обычные S3/S4 heartbeat/save. Ошибка сохраняет черновик и не даёт READY;
  `NOTE_NOT_READY`/сетевые ошибки повторяются ограниченно с тем же requestId/update до
  нового локального намерения. `seq` неопубликованного хвоста фиксируются ДО снятия
  документа, чтобы более поздние правки не потерялись и ушли обычным save-пакетом.
- `CREATING`: строки не входят в READY-список; создатель сохраняет локальный черновик
  (в т.ч. при уже появившейся `CREATING`-строке проекции). После READY — обычный
  просмотр/редакция и busy у других.
- Удаление: `NOTE_BUSY` классифицируется как терминальный `busy` (не общая ошибка и не
  успех), `DELETE_NOTE` не применяется, строка остаётся/возвращается в списке после
  прогона push и показывает `note-delete-blocked` с
  `COPY.notes.deleteBlockedByEditing`; автоматического ретрая нет. Прежние
  conflict/gone/unsupported и восстановление/корзина сохранены.
- Тесты: `firstSavedVersion.test.ts` (v2 URL/тело/разбор/типизированный отказ),
  `notesLifecycle.test.ts` (`NOTE_BUSY`, `CREATING`-черновик и его отсутствие в READY),
  `noteSession.test.ts` (draft открывается в редактировании, первая версия даёт
  editing+grant+savedRevision и открывает сокет; `NOTE_NOT_READY` сохраняет draft и
  повторяет с той же идентичностью), `noteRowFormat.test.ts` (`note-delete-blocked`).
- Проверки: `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — exit 0; 273 test files / 3821 tests. Evidence:
  `_bmad-output/implementation-artifacts/evidence/E11-S6-gates.txt`.
- Известный остаток S6: оптимистичная exit-анимация удаления доводится до конца до ответа
  сервера; при `NOTE_BUSY` строка возвращается и получает `note-delete-blocked` после
  прогона push, а не отменяет анимацию заранее. Ручная приёмка устройства/эмулятора —
  внешний пункт; S7/S8 не входят в S6.
