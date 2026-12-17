---
story: E11-S2
epic: E11
title: "View-first UI и режимы просмотра/редактирования"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S1]
external_dependencies:
  - "contract 2.0.0 (pinned in E11-S1)"
ad: [AD-41, AD-50, AD-52, AD-53, AD-56, AD-57, AD-58]
requirements: [FR2, FR3, NFR1, NFR2, NFR3, NFR4, NFR5, NFR7, NFR8, NFR9, NFR10, NFR12, AR1, AR2, AR4, AR6, AR8, AR9, AR11, AR13, AR15, UX-DR1, UX-DR2, UX-DR3, UX-DR4, UX-DR5, UX-DR9, UX-DR10, UX-DR11, UX-DR12, UX-DR13, UX-DR14, UX-DR15, UX-DR16]
---

# E11-S2 — View-first UI и режимы просмотра/редактирования

## Цель

Сделать просмотр режимом по умолчанию для `TEXT` и `CHECKLIST`: заметка открывается и показывает последнюю сохранённую версию без редактора, нижней панели и редакторских контролов. Добавить в шапку явное действие режима «Редактировать»/«Готово», провести его через чистую модель S1 и минимальный онлайн-acquire/release права, чтобы вход в редактирование был настоящим (ввод только после подтверждения сервера, `LEASE_BUSY` — disabled с причиной), а технический read-only остался отдельным состоянием без действия «Редактировать». Полная жизнь права (heartbeat, наблюдение, гонка, истечение) — S3; сохранение пакетом — S4; офлайн-черновик — S7.

## User story

Как участник NoteSpaces, я хочу открывать заметку и сначала читать последнюю сохранённую версию, а редактирование включать только явным действием и только когда сервер подтвердил моё право, — чтобы случайный ввод не менял заметку, а занятая заметка была понятно недоступна для редакции.

## Зависимости

**Внутренние:** E11-S1 — контракт `2.0.0`, `/v2`/v2-origins, типы и чистая модель сессии. **Внешние:** контракт `2.0.0` и backend lease API в рабочем дереве.

### Внешняя зависимость

Контракт `2.0.0` уже закреплён в S1. Heartbeat/наблюдение/гонка/истечение и полная классификация исходов права — S3; сетевой save-пакет — S4. В S2 acquire/release — минимальные онлайн-вызовы через API-клиент; без heartbeat и без наблюдения.

## Acceptance Criteria

### AC1 — Просмотр по умолчанию для `TEXT` и `CHECKLIST`

**Given** заметка `TEXT` или `CHECKLIST` открыта по `noteId`,
**When** экран показывает документ,
**Then** по умолчанию режим — `view`: показывается последняя сохранённая версия (мета-строка «чип + дата», заголовок/тело или строки чек-листа); `EditorHost`, `EditorBottomPadded`, нижняя панель форматирования, поле ввода, кнопки/переключатели/перестановка/удаление чек-листа не монтируются; `note-view-editor`/`note-view-editor-area` в просмотре отсутствуют.
**And** для `CHECKLIST` в просмотре строки пунктов и их отметки читаются, но контролы не рендерятся (не только disabled): ни текстовых полей, ни add/remove/move/toggle, ни меню действий; пустой чек-лист показывает пустое состояние без кнопки добавления.
**And** новая сохранённая версия, пришедшая от сервера, появляется в просмотре без ручного перезахода/перезагрузки экрана; локальные неопубликованные правки других/этого устройства в просмотре не показываются (механизм сохранения — S4; S2 не добавляет второй путь).

### AC2 — Шапка и единственный вход в расписание

**Given** открытая заметка в любом состоянии, кроме загрузки/ошибки/недоступности/технического read-only,
**When** рисуется шапка,
**Then** правые действия идут в порядке: индикатор соединения (без роли кнопки), дата/кнопка расписания, действие режима последним; в просмотре дата доступна в шапке; в редактировании `TEXT` с поднятым редактором дата только в нижней панели, в остальных состояниях/режимах — в шапке; на экране ровно один вход в расписание; действие режима — компактная кнопка с видимой подписью из `COPY`, областью нажатия не меньше 44 и в одну строку.
**And** `testID` действия: `note-view-edit` в просмотре, `note-view-done` в редактировании; прежние `testID` (`note-schedule-open`, `note-view-content`, `note-view-meta`, `note-view-date`, `note-view-editor-read-only`, чек-листные id) сохраняются по назначению; `note-view-editor-read-only` остаётся только техническим read-only.
**And** на 320 dp шапка с индикатором, датой и действием режима не даёт горизонтального скролла; существующие `PageHeader`-контракт, кнопка «назад» и fallback не меняются.

### AC3 — Состояния режима в просмотре: свободно / ожидание / занято / гонка / отказ

**Given** заметка свободна в просмотре,
**When** пользователь нажимает `note-view-edit`,
**Then** модель переходит в `requesting`; пока право не подтверждено, редактор/контролы не активны и ввод недоступен; действие `note-view-edit` disabled, в контенте показан статус `note-view-edit-pending` с текстом `COPY.noteView.requestingEdit` (`Requesting edit access…`), доступное имя disabled-действия включает эту причину (`COPY.noteView.editUnavailableA11y(reason)`); ничего не отправляется в документ/сеть как запись.
**Given** право подтверждено (`LeaseGrantResult`),
**Then** модель переходит в `editing`; `note-view-edit` заменяется на `note-view-done`; для `TEXT` монтируются редактор и нижняя панель, для `CHECKLIST` — прежние контролы; ввод становится доступен; дата уходит в панель/шапку по правилу AC2.

**Given** сервер вернул `LEASE_BUSY` (или наблюдение busy),
**Then** заметка остаётся в просмотре; `note-view-edit` disabled; причина видна текстом в контенте статусом `note-view-edit-busy`: `COPY.noteView.busyBy(who)` (`Edited by {who}`) или `COPY.noteView.busyAnotherDevice` (`Open on another device`); доступное имя disabled-действия включает причину; ввод недоступен; авто-повтор/очередь не запускаются.
**Given** проиграна гонка (одновременный acquire, сервер вернул busy/`details.currentHolder`),
**Then** проигравший остаётся в просмотре, не получает ввод, видит уведомление `note-view-edit-race-lost` с текстом `COPY.noteView.raceLost`; отдельный статус `note-view-edit-busy` в этом состоянии не дублируется; повторно попробовать можно только явным нажатием позже.
**Given** сервер вернул иной типизированный отказ acquire (`LEASE_NOT_HELD`, `LEASE_EXPIRED`, `LEASE_RELEASED`, `LEASE_STALE_FENCE`, `NOTE_NOT_READY`, `ACCESS_REVOKED`, `UPGRADE_REQUIRED`, неизвестный код),
**Then** ввод не включается; состояние/уведомление типизировано, не маскируется под busy; `UPGRADE_REQUIRED`/неизвестный код не ретраятся автоматически; текст — из словаря `COPY`/причина по коду, не из `detail`.

### AC4 — «Готово», «Назад», закрытие и минимальный release

**Given** режим `editing`,
**When** пользователь нажимает `note-view-done`, «Назад» или уходит с экрана/закрывает заметку,
**Then** действие завершает редактирование: вызывается release с текущими `editSessionId`/`fence` (онлайн, не через outbox), после успеха/типизированного «уже не моё» модель возвращается в `view`, редактор/контролы размонтируются, действие снова `note-view-edit`; состояние права после освобождения отражается моделью (наблюдение сервера — S3).
**And** повторный release тем же держателем/fence безопасен и не создаёт новый lease; release чужим/старым fence не освобождает новое право (серверный отказ не превращается в успех); при сетевом сбое release локальный ввод всё равно прекращается, а окончательное истечение решает сервер (S3).
**And** переход в расписание и обратно не является завершением сессии: сессия/право сохраняются, возврат в заметку не показывает заново запрос права (детали контролов расписания и записи — S5).

### AC5 — Технический read-only отделён

**Given** заметка технически read-only (`SCHEMA_UNSUPPORTED`, unavailable/access, document limit, структурный/иной существующий bar),
**When** экран открыт,
**Then** сохраняются прежние полоски/состояния и чтение; действия «Редактировать» (`note-view-edit`) нет; `note-view-editor-read-only` относится только к этому состоянию; продуктовый просмотр не подписывается как read-only и не показывает `note-view-editor-read-only`.
**And** переключение состояния (например, загрузка → просмотр, просмотр → занятость) не прячет шапку и не заменяет её баннером; порядок проверок `resolveNoteView` сохраняет загрузку/ошибку/недоступность/технический read-only приоритетными над режимом.

### AC6 — Модель, интеграция и границы

**Given** `editSessionState` из S1,
**When** S2 добавляет режимы и минимальные lease-действия,
**Then** `NoteSessionView`/`useOpenNote`/`noteViewState` получают из модели режим, наблюдение busy, grant, pending и причину; `NoteViewPage` не вычисляет режим/доступность сам и не импортирует `shared/lib`; lease acquire/release вызываются через порт/API-клиент, не из разметки; все решения о показе контролов — из чистого состояния.
**And** `checklistEditorState`/`ChecklistEditor` получают явный признак режима/интерактивности: в `view` контролы не рендерятся; peer/awareness-политика из E10 в S2 не усиливается и не используется для режима (окончательное снятие — S8); `note.editable` больше не является условием монтирования редактора в просмотре.
**And** модель S1 не получает `Date.now`/таймеров/heartbeat/наблюдения за lease в S2; acquire/release — один запрос на действие; `requestId`/`editSessionId` — ULID из существующего генератора; lease-операции не пишутся в outbox и не выполняются в `DEGRADED`.

### AC7 — `COPY`, `testID`, доступность и адаптивность

**Given** обновлённая UX-спека (`header-contract.md`, `page-layouts.md`, CAP-8/9/16),
**Then** в `src/shared/config/copy.ts` добавлены ключи (и только используемые в S2): `noteView.edit`, `noteView.done`, `noteView.requestingEdit`, `noteView.busyBy(who)`, `noteView.busyAnotherDevice`, `noteView.editUnavailableA11y(reason)`; тексты — английские из таблицы спеки; в разметке нет литералов (страж `englishCopyBoundary` обновляется явно).
**And** `testID` `note-view-edit`, `note-view-done`, `note-view-edit-pending`, `note-view-edit-busy`, `note-view-edit-race-lost` объявлены в словаре страницы/модели; новые статусы — live-region/доступный текст, не только цвет/иконка; disabled-действие имеет `accessibilityState={{ disabled: true }}` и доступное имя с причиной; порядок фокуса «назад» → заголовок → правые действия сохранён.
**And** цвета/отступы — только семантические токены/существующие обёртки; `heroui-native`, `StyleSheet.create`, hex — в пределах существующих границ; новых экранов/маршрутов/пунктов таббара/карточек нет.

### AC8 — Тесты, стражи и гейты

**Given** изменения S2,
**Then** обновлены/добавлены: `src/entities/note/model/__tests__/noteSession.test.ts` (режимы, acquire/release, busy/pending/refusal), `src/pages/note-view/model/__tests__/noteViewState.test.ts` (view/edit/read-only/priorities), `src/test/__tests__/notePageComposition.test.ts` (в просмотре нет `<EditorHost>`/`<EditorBottomPadded>`/контролов; условие монтажа — режим, не `note.editable`), `src/test/editor/readOnly.test.ts`, `src/test/__tests__/pageBackFallback.test.ts`, `src/test/__tests__/englishCopyBoundary.test.ts`, новые тесты модели/экрана без рендерера (чистые функции + fake lease port), тесты fake API transport для acquire/release (`/v2/notes/{noteId}/lease/acquire|release`).
**And** старые ожидания, где `note.editable` монтировал редактор в просмотре, переписаны явно с причиной; ни один прежний `testID` не потерян; `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; на устройстве/эмуляторе проверены свободная и занятая заметка, вход/выход, pending, отсутствие контролов в просмотре, технический read-only.

## Файлы/пути

- `src/entities/note/model/editSessionState.ts` — расширение/использование чистой модели из S1 (режимы, lease-наблюдение/grant, `editAction`, причины); `src/entities/note/index.ts` — публичные типы/функции.
- `src/entities/note/model/noteSession.ts` — порт/состояние acquire/release, интеграция режима и busy/pending в `NoteSessionView`; `src/entities/note/model/useOpenNote.ts` — проводка lease-клиента (API `shared/api`) и действий экрана.
- `src/shared/api/endpoints.ts`, `client.ts`, `types.ts` — методы acquire/release lease (и путь lease), типы `LeaseRequest`/`LeaseGrantResult` уже из S1; без renew/observe (S3).
- `src/pages/note-view/model/noteViewState.ts` — вход/решение режима, приоритеты, `editAction`, busy/pending/race; `src/pages/note-view/ui/NoteViewPage.tsx` — шапка с действием режима, монтирование редактора/панели только в `editing`, read-only чек-лист, статусы/уведомления под шапкой, `COPY`/`testID`.
- `src/entities/note/model/checklistEditorState.ts`, `src/entities/note/ui/ChecklistEditor.tsx`, `ChecklistItemRow.tsx`, `src/entities/note/ui/NoteBody.tsx` (только если нужно для view-режима) — представление строк без контролов в просмотре; `src/features/edit-checklist/ui/*` не используются в просмотре.
- `src/shared/config/copy.ts` — новые ключи из UX-DR10; `src/shared/config/copy.test.ts`/`src/test/__tests__/englishCopyBoundary.test.ts` — при наличии.
- Тесты: `src/entities/note/model/__tests__/noteSession.test.ts`, `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/__tests__/notePageComposition.test.ts`, `src/test/editor/readOnly.test.ts`, `src/test/__tests__/pageBackFallback.test.ts`, `src/test/__tests__/englishCopyBoundary.test.ts`, `src/entities/note/ui/__tests__`/модельные тесты (если существуют; новые — в `src/entities/note/model/__tests__` и `src/pages/note-view/model/__tests__`).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/note/model
npx vitest run src/pages/note-view
npx vitest run src/test/__tests__/notePageComposition.test.ts
npx vitest run src/test/__tests__/pageBackFallback.test.ts
npx vitest run src/test/__tests__/englishCopyBoundary.test.ts
npx vitest run
npm run ci
```

Проверка композиции/контролов:

```text
Select-String -Path src\pages\note-view\ui\NoteViewPage.tsx -Pattern "note-view-edit|note-view-done|note-view-edit-pending|note-view-edit-busy|note-view-edit-race-lost|hasEditor|note.editable"
Get-ChildItem -Recurse src\pages\note-view,src\entities\note -Include *.tsx | Select-String -Pattern "<EditorHost|<EditorBottomPadded|note-checklist-item-add|note-checklist-item-toggle"
```

Вторая команда не должна находить безусловное монтирование редактора/контролов в просмотре; условие должно читать режим из модели. На устройстве/эмуляторе: открыть свободную/занятую `TEXT` и `CHECKLIST`, проверить «Редактировать» → pending → редакция → «Готово»/«Назад», отсутствие контролов в просмотре, отказ busy и технический read-only.

## Границы стори и промежуточное состояние

- **Входит:** просмотр по умолчанию, read-only представление чек-листа, шапка/действие режима, pending/busy/race/refusal состояния для входа, минимальный acquire/release, новые `COPY`/`testID`, стражи/тесты.
- **Не входит:** heartbeat/истечение/GET lease/`LEASE_STATE`/повторное включение по наблюдению (S3); save-пакет/автосохранение/статусы сохранения (S4); запись чек-листа/расписания под правом (S5); новая заметка/удаление (S6); офлайн-черновик/копия/миграция (S7); полное снятие peer/awareness-политики и E10-тестов (S8).
- **Промежуточное состояние:** после S2 онлайн-вход в редактирование через acquire и выход через release работают, но без heartbeat/наблюдения (S3) и без сохранения пакетом (S4): локальные правки остаются на устройстве и не публикуются. Это не релизное состояние; в отчёте стори указать.

## Вне объёма

Backend/контракт/архитектура/PRD/UI-спеки/proposal; новые экраны/маршруты/таббар; новый редактор/state-менеджер/зависимости; heartbeat/наблюдение/гонка-оркестрация (S3); сохранение/статусы (S4); правки чек-листа/расписания в просмотре; офлайн-черновик; новая заметка; удаление; awareness-политика; возврат совместной правки/merge.

## Ссылки на AD

- **AD-56** — право записи: acquire/release онлайн, ввод только после grant, busy не решается локально.
- **AD-57** — просмотр по умолчанию, редактор только в режиме редактирования, технический read-only отделён.
- **AD-58** — офлайн-черновик в S7; S2 не открывает ввод при сетевом отказе приобретения.
- **AD-41/AD-50** — экран читает модель/порты, не движки; UI только в существующих слоях.
- **AD-52/AD-53** — обёртки/токены, без hex.

## Задачи (чеклист)

- [x] Расширить `editSessionState`/`noteSession` режимами view/requesting/editing, busy/pending/refusal и минимальными acquire/release через API-клиент.
- [x] Перевести `NoteViewPage`/`noteViewState` на модель режима: редактор/панель/контролы только в `editing`; просмотр `TEXT`/`CHECKLIST` без контролов; read-only отдельно.
- [x] Добавить действие `note-view-edit`/`note-view-done` в шапку с правильным порядком, датой, доступностью, `COPY` и `testID`.
- [x] Добавить pending/busy/race-lost уведомления/статусы и причину disabled; не вводить автоповтор/очередь.
- [x] Подключить release на «Готово»/«Назад»/закрытие; убедиться, что переход в расписание не завершает сессию (проверка — S5 для контролов).
- [x] Обновить/добавить тесты модели/экрана/композиции/копий/доступности; переписанные ожидания — с причиной.
- [ ] Проверить гейты 0, границы FSD/токенов/отсутствие новых зависимостей и устройство/эмулятор.
- [ ] Коммит `feat(E11-S2): …` (делает разработчик).

## Implementation Notes (E11-S2)

**Статус.** Локальная реализация S2 завершена; `npm run ci` зелёный (270 файлов / 3753 теста).
Статус — `review`: ручная проверка на устройстве/эмуляторе (AC8) не выполнялась; коммит не
создавался. Остальные внешние пункты — S3–S8.

**Что сделано.**
- **API lease (S2-минимум).** `shared/api`: `leasePaths.acquire/release`, методы
  `acquireNoteLease`/`releaseNoteLease` на `/v2` (`POST`), парсинг `LeaseGrantResult`, release
  требует `204`. `LEASE_BUSY` остаётся `Problem` с `details.currentHolder`, без автоповтора.
- **Порты в сессии.** `useOpenNote` подключает acquire/release к API-клиенту, разбирает
  `Problem.code` в типизированную `EditReason` (сеть/`429` → `SERVICE_UNAVAILABLE`, `FORBIDDEN` →
  `ACCESS_REVOKED`, `NOT_FOUND`/`GONE` → `NOTE_DELETED`, неизвестное → `UNSUPPORTED`) и достаёт
  держателя из `details.currentHolder`; `detail` для ветвления не используется.
- **`noteSession`.** `NoteSessionView.edit` несёт `EditSessionState`. `requestEdit()` генерирует
  `editSessionId`/`requestId` существующим ULID-генератором, переходит в `requesting`, не
  запускает второй acquire в полёте, применяет `LeaseGrantResult` только при актуальной попытке,
  `LEASE_BUSY` даёт просмотр + `raceLost` + наблюдение busy с серверным держателем, прочие отказы
  типизированы. `finishEdit()` локально прекращает ввод и best-effort освобождает право;
  `deactivate`/закрытие сессии также освобождают активное право. В `DEGRADED` lease-операции не
  выполняются (типизированный `SERVICE_UNAVAILABLE`, право не ставится в outbox). `accessRevoked`
  переводит модель в технический read-only. Модель S1 в S2 не получила таймеров/heartbeat.
- **Презентация режима.** В `editSessionState` добавлена чистая
  `describeEditSessionPresentation(edit)`: действие шапки (`Edit`/`Done`/pending), тексты
  `COPY` (`requestingEdit`, `busyBy`, `busyAnotherDevice`, `raceLost`, типизированный отказ) и
  признак `interactive` (только `editing` с grant). Страница передаёт её в `resolveNoteView`;
  `noteViewState` остаётся Node-тестируемым без импорта React Native.
- **Экран (`NoteViewPage`).** По умолчанию просмотр: редактор и нижняя панель монтируются только
  при `view.showEditor`, редакторские контролы чек-листа — только при `view.showChecklistControls`;
  в просмотре чек-лист рисует строки и отметки обычным текстом без полей/кнопок/меню, пустой
  список — существующее пустое состояние без кнопки добавления. Действие режима стоит последним
  в шапке (соединение → дата/расписание → режим), имеет видимую подпись, `testID` из модели,
  `accessibilityState` и доступное имя с причиной. Статусы pending/busy/race-lost и типизированный
  отказ вынесены под шапку в существующую форму полоски, live-region, без второго действия; при
  race-lost busy-статус не дублируется. «Назад» и уход завершают сессию и освобождают право,
  переход в расписание — только `router.push` и сессию не завершает. Даты в шапке нет, когда
  поднят редактор `TEXT` (она в нижней панели).
- **Чек-лист.** `resolveChecklistEditorState`/`useChecklistEditor`/`ChecklistEditor` получили явный
  `interactive`; в просмотре `editable`/`can*` ложны (не технический read-only: причина схемы не
  подменяется), footer не монтируется, строки читаются.
- **COPY/testID.** Добавлены `noteView.edit`, `done`, `requestingEdit`, `busyBy`,
  `busyAnotherDevice`, `editUnavailableA11y`, `raceLost` с точными текстами UX-спеки; `testID`
  режима и статусов объявлены в модели/словаре страницы. Новых экранов/маршрутов/таббара и
  зависимостей нет.

**Ключевые решения.**
- `LEASE_BUSY` трактуется как проигранная гонка: `raceLost=true`, наблюдение busy с держателем,
  disabled-действие; busy-статус не показывается вторым. Повтор возможен только новым явным
  нажатием — автоповтора/очереди нет.
- Для типизированных отказов, кроме busy/pending/race, используется существующая строка
  `COPY.errors.actionFailedWithCode(reason)`; новых ключей сверх UX-спеки не вводится.
- Право не освобождается через outbox: все lease-вызовы — онлайн через API-клиент.

**Ограничение промежуточного состояния (честно).** Пункт AC1 «локальные неопубликованные правки
не показываются в просмотре» в S2 закрыт лишь в части «просмотр не монтирует редактор и не даёт
вводить»: до S4 локальный `yjs_updates`-хвост по-прежнему загружается в тот же `Y.Doc`, поэтому
после завершения S2-редакции он может быть виден в документе этого устройства. Граница
сохранённой версии/`savedRevision` и показ только сохранённого завершаются в S4; второго пути
сохранения S2 не добавлял.

**Проверки.** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — exit 0; 270 test files / 3753 tests. Новые/обновлённые тесты:
`src/shared/api/__tests__/editLease.test.ts`, `.../noteSession.test.ts` (view/pending/acquire/
release/race/refusal/DEGRADED), `.../noteViewState.test.ts` (презентация режима и приоритеты),
`.../notePageComposition.test.ts` (редактор/контролы только по режиму, статусы), `.../copyEditMode.test.ts`,
`.../editSessionState.test.ts`. Evidence: `_bmad-output/implementation-artifacts/evidence/E11-S2-gates.txt`.
