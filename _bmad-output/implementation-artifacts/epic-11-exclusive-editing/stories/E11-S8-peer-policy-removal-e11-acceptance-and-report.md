---
story: E11-S8
epic: E11
title: "Снятие peer-политики, collaborative-тесты, приёмка и отчёт"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S7]
external_dependencies:
  - "backend/contract 2.0.0 deployed on staging with exclusive editing (backend working tree/release)"
  - "release Android build/test device per repository rules"
ad: [AD-30, AD-33, AD-39, AD-42, AD-44, AD-50, AD-57, AD-59]
requirements: [FR10, FR1, FR2, FR3, FR4, FR5, FR6, FR7, FR8, FR9, FR11, FR12, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, NFR12, AR1, AR2, AR3, AR4, AR5, AR6, AR7, AR8, AR9, AR10, AR11, AR12, AR13, AR14, AR15, AR16, UX-DR1, UX-DR2, UX-DR3, UX-DR4, UX-DR5, UX-DR6, UX-DR7, UX-DR8, UX-DR9, UX-DR10, UX-DR11, UX-DR12, UX-DR13, UX-DR14, UX-DR15, UX-DR16, UX-DR17, UX-DR18]
---

# E11-S8 — Снятие peer-политики, collaborative-тесты, приёмка и отчёт

## Цель

Закрыть эпик: убрать из клиента продуктовую модель Epic 10 (awareness как политику записи, peer-guard перестановки, коллизию/read-only по числу клиентов), обновить или удалить collaborative-тесты, сохранив convergence как проверку robustness и структурную валидацию входящего документа как защиту данных. Затем доказать весь Epic 11 двухклиентским/двухдевайсным сценарием на staging (контракт `2.0.0`, release-сборка Android) и оформить раздел `[E11]` в `measurements.md`, evidence и финальный отчёт без открытых вопросов.

## User story

Как владелец продукта и команда, мы хотим, чтобы после эпика в коде и тестах не осталось двойной модели «совместной правки», а эксклюзивное редактирование было доказано на реальном staging двумя клиентами/устройствами и подтверждено честным отчётом без открытых вопросов.

## Зависимости

**Внутренние:** E11-S7 — все пользовательские потоки и миграция реализованы; S1–S7 — предмет приёмки. **Внешние:** backend/contract `2.0.0` на staging и release-сборка Android/устройства.

### Внешняя зависимость

Блокирующая и **не клиентская**: backend с контрактом `2.0.0` и исключительным редактированием должен быть развёрнут на staging (релиз закоммичен, миграция применена, backend-тесты/приёмка зелёные); release-сборка Android собирается по правилам репозитория; два устройства/клиента и два аккаунта в общем workspace доступны. Без этого S8 не может быть закрыт; backend-код и контракт не изменяются клиентской стори.

## Acceptance Criteria

### AC1 — Снятие peer/awareness-политики

**Given** клиент после S7,
**When** проверяются решения о доступности записи/перестановки/read-only,
**Then** ни одно из них не зависит от awareness, `peerCount`, `checklistPeers`, числа клиентов или присутствия: убраны `resolveReorderPolicy`/`REORDER_BLOCKED_PEER` (или их продуктовое использование), peer-условия в `checklistEditorState`/`useChecklistEditor`/`checklistActionState`/`noteSession`/`NoteViewPage`; перестановка, добавление, правка, удаление, отметка, чек-лист/расписание/редактор доступны по режиму+подтверждённому праву/fence и доменным причинам (схема, предел, overlay/расписание, отсутствие права), а не по числу клиентов.
**And** `src/shared/lib/content/checklist/write.ts`/`edit.ts` больше не требуют `reorder.peerCount`; `moveItem` остаётся только в единственной двери записи; один писатель обеспечивается серверным lease/fence, а не клиентским guard.
**And** `checklistPeers` удаляется из `NoteSessionView`/порта сессии (или перестаёт быть продуктовым входом); `getAwareness()`/публикация присутствия после sync-step-1 удаляются из продового realtime/сессии, если не используются иной продуктовой функцией; в UI нет аватаров, курсоров, списка «кто здесь», поверхности присутствия и `testID note-presence-*`.

### AC2 — Awareness остаётся только частью протокола

**Given** контракт `2.0.0` и кодек `notespaces-yjs-v2`,
**Then** кадр `AWARENESS` (`0x01`) по-прежнему кодируется/декодируется по контракту (эфемерный, ≤16 KiB, не персистится, не авторизация), покрыт conformance-векторами/тестами кодека; продовый клиент не пишет awareness в SQLite/логи и не использует его для права/UI; `awarenessPersisted: false` и лимит `maxAwarenessBytes` взяты из контрактного источника; схема SQLite/миграции не получают awareness-таблиц/колонок.
**And** в коде нет `peer`/`awareness`-гейтов и чтения числа клиентов для действий; статический страж это доказывает; при этом структурная проверка входящего документа (схема v1/дубликат `id`/неизвестные поля/строковый `text`) и отказ входящего апдейта по форме сохраняются как защита данных (AD-43), но ветка «коллизия из-за второго клиента» и автоснятие по пустому awareness удалены; структурный отказ снимается чистым входящим апдейтом/перезагрузкой/поколением, а не presence-сигналом.

### AC3 — Обновление/удаление collaborative-тестов

**Given** тесты E10 и связанные стражи,
**Then** `src/shared/lib/content/checklist/__tests__/policy.test.ts` (если существует) удаляется; `src/test/__tests__/collaborationPolicy.test.ts` переписывается/удаляется с явной причиной; `src/test/epic10/endToEnd.test.ts`/`support.ts` и `src/test/__tests__/epic10Boundaries.test.ts` обновляются: удаляются проверки peer-guard/awareness-политики/«коллизия снимается пустым awareness»/«второй клиент блокирует перестановку»; структурные проверки схемы входящего документа и convergence-duplicate/reorder/delay остаются как проверка robustness протокола/формы, но нигде не называются доказательством R7.
**And** `src/test/convergence/*` (если используется) остаётся низкоуровневой проверкой сходимости/устойчивости (duplicate/reorder/delay), обновлённой под v2-кодек/локальный Y.Doc, без продуктовых утверждений о совместной правке; старые golden-векторы/фикстуры `1.1.0` не переписываются; conformance 2.0.0 (`exclusiveEditing`, `realtimeV2Frames`, `yjsSchema`, `noteLifecycle`, `sync`, `realtimeFrames`) исполняется/названо неисполнимое.
**And** старые тесты не «ослабляются до зелёного»: каждое удалённое/переписанное ожидание перечислено в отчёте стори с причиной; исторические `epic-10-collaboration-final-report.md`, тексты стори E10 и разделы `measurements.md` E10 не редактируются; `git diff --numstat` по ним — 0 удалений (кроме, при необходимости, пометки superseded только в планировании/архитектуре, уже сделанной ранее, не в этой стори).

### AC4 — Двухклиентский автоматический сценарий E11

**Given** новый harness `src/test/epic11/support.ts` + `src/test/epic11/endToEnd.test.ts` (две независимые сборки: своя SQLite, свой `Y.Doc`, свой `noteSession`, общий fake/loopback v2-сервер, реализующий lease/fence/savedRevision/характерные исходы контракта),
**When** прогоняется сквозной сценарий,
**Then** проверяются шаги:
1. A открывает заметку в просмотре; B открывает её же в просмотре; оба видят последнюю сохранённую версию.
2. A нажимает «Редактировать» → acquire → editing; B видит busy/disabled и не может писать; локальные неопубликованные правки A не видны B; автосохранение A даёт `savedRevision` и B видит только сохранённое без перезахода; попытка B писать/сохранить отклонена типизированно.
3. A завершает «Готово» (flush+release); B получает `FREE`/снова может нажать «Редактировать» без перезахода и редактировать.
4. Гонка: одновременный acquire A и B — ровно один получает право, проигравший остаётся в просмотре с уведомлением, ввод не включается, автоповтора нет.
5. Модель busy/истечение/heartbeat/старый fence: после передачи старый владелец не пишет; heartbeat не оживляет истёкшее право.
6. Офлайн: B входит в черновик, правит без сети; при связи с совпавшей базой применяет; при занятости/расхождении базы сохраняет копию, получает уведомление/Open copy, оригинал показывает серверную версию, версии не слиты.
7. Новая заметка: создатель офлайн/онлайн редактирует; до первой версии другой не видит/не занимает/не удаляет; после `READY` и освобождения права создателя другой может редактировать.
8. Удаление занятой заметки — `NOTE_BUSY`, строка остаётся, отказ показан; после освобождения удаление успешно.
9. Чек-лист/расписание под правом; occurrence-отметка в календаре во время чужой редакции доступна; `editContexts` в push корректен.
10. Отзыв доступа/logout инвалидируют право и следуют AD-32/AD-36.
11. Миграция seed-базы `1.1.0` не отправляет старые данные и сохраняет их (или ссылка на отдельный тест S7, если вынесено).
**And** ни один шаг не ходит в реальную сеть/WebView; используются настоящие `Y.Doc`/SQLite и fake/loopback; в отчёте сценария — только коды/счётчики/время, без текста/байтов.

### AC5 — Staging-приёмка на устройстве/двух устройствах

**Given** staging с backend-релизом `2.0.0` и release-сборка Android по правилам репозитория,
**When** выполняется приёмка на двух устройствах/клиентах (и/или двух аккаунтах в общем workspace),
**Then** проверены все сценарии §5.3 Sprint Change Proposal и UX Success signal: просмотр по умолчанию; «Редактировать» → право; занято/disabled с причиной; второй клиент видит только сохранённое; Done/освобождение → вход без перезахода; гонка; автосохранение/статусы/ошибка без потери; «Готово»/«Назад»/закрытие; офлайн-черновик и конфликт с копией/Open copy; новая заметка с барьером; удаление занятой; второе устройство того же аккаунта busy; чек-лист/расписание в редакции, occurrence в календаре при чужой редакции; отзыв доступа/logout; отсутствие старых v1-путей/протокола.
**And** зафиксированы evidence без контента/тикетов/токенов (логи/экраны/идентификаторы, коды, счётчики), модель устройств/эмулятора, версия сборки, commit staging/контракта, дословные команды; при любом расхождении с контрактом/UX-спекой — блокер, а не «принято глазами»; старые сборки после cutover не пишут (проверено/названо, если проверка ограничена).

### AC6 — Измерения, evidence и финальный отчёт

**Given** успешная приёмка,
**Then** в `_bmad-output/implementation-artifacts/measurements.md` добавляется новый раздел `[E11]` (старые разделы не изменяются; `git diff --numstat` по старым разделам — 0 удалений): стенд, дата, commit, дословные команды, числа (например: время acquire grant/busy, время от локальной правки до `Saved` при стабильной сети, число/размер save-пакетов, число кадров/соединений, время создания копии/миграции, число прогнанных тестов); без текста, payload, base64, тикетов.
**And** создаётся `_bmad-output/implementation-artifacts/epic-11-exclusive-editing-final-report.md`: список стори E11-S1…E11-S8 со статусом и чем проверены; что доказано и чем; числа/ссылка на `[E11]`; все переписанные/удалённые старые ожидания с причиной; что эпик **не** доказывает (backend-реализация вне клиентского отчёта, production не развёрнут, отсутствие presence/awareness-UI, отсутствие merge/истории/серверного черновика, ограничения staging-приёмки); отдельный раздел открытых вопросов — явно «вопросов нет»; ссылка на evidence.
**And** evidence лежит в `_bmad-output/implementation-artifacts/evidence/` (например `E11-gates.txt`, `E11-staging-*.txt`): коды выхода, число файлов/тестов, ключевые коды/счётчики, без контента/тикетов/токенов; `npm run ci` — 0; существующие E1–E9 тесты зелёные; старые отчёты/измерения не переписаны.

### AC7 — Финальные проверки и границы

**Given** завершение эпика,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; в `src/` и тестах нет рабочих ссылок на retired `/v1/notes…`, `/v1/sync…`, `/v1/occurrences…`, `notespaces-yjs-v1`; `contracts/releases/1.1.0` и старые golden/фикстуры не переписаны; контракт `2.0.0` и пин совпадают; `contracts/` (кроме уже добавленного релиза 2.0.0 в S1), `ARCHITECTURE-SPINE.md`, общий PRD, UI-спеки, proposal, backend — без diff от клиентской стори; новых зависимостей/экранов/маршрутов/таббара нет.
**And** в отчёте нет открытых вопросов; если обнаружено ограничение, оно названо как граница/«не доказано», а не как вопрос или тихое допущение; `sprint-status.yaml` не создаётся/не правится этой нарезкой; коммит `feat(E11-S8): …` делает разработчик.

## Файлы/пути

- `src/shared/lib/content/checklist/{policy,edit,write}.ts`, `src/entities/note/model/{noteSession,checklistEditorState,useChecklistEditor,editSessionState}.ts`, `src/features/edit-checklist/model/checklistActionState.ts`, `src/pages/note-view/{model/noteViewState.ts,ui/NoteViewPage.tsx}`, `src/entities/note/index.ts` — удаление peer/awareness-полей/условий/`REORDER_BLOCKED_PEER`; сохранение структурной проверки входящего документа (AD-43) и единственной двери `moveItem`.
- `src/shared/lib/realtime/{engine,awareness,handshake,index}.ts`, `src/protocol/awareness.ts` — удаление продуктовой публикации/подписки awareness из сессии/движка (если не нужна), сохранение кодека/лимита/конформанса; `src/entities/note/model/noteSession.ts` — удаление `checklistPeers`.
- Тесты: удалить/переписать `src/shared/lib/content/checklist/__tests__/policy.test.ts`, `src/test/__tests__/collaborationPolicy.test.ts`, `src/test/epic10/*`, `src/test/__tests__/epic10Boundaries.test.ts`, `src/test/convergence/*` (robustness), `src/shared/lib/realtime/__tests__/awareness.test.ts`/`engine.test.ts` (только продуктовая часть; кодек-тесты сохранить); обновить `src/test/__tests__/{checklistBoundary,checklistAuthorityBoundary,notePageComposition,englishCopyBoundary,occurrenceBoundary,scheduleBoundary,notesListBoundary}.test.ts`.
- Новый harness: `src/test/epic11/support.ts`, `src/test/epic11/endToEnd.test.ts` (и, при необходимости, `src/test/__tests__/epic11Boundaries.test.ts`).
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел `[E11]` (старые не трогать).
- `_bmad-output/implementation-artifacts/epic-11-exclusive-editing-final-report.md` — новый отчёт.
- `_bmad-output/implementation-artifacts/evidence/E11-gates.txt` и staging-evidence — новые файлы (без контента/секретов).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content
npx vitest run src/shared/lib/realtime
npx vitest run src/test/__tests__/epic10Boundaries.test.ts
npx vitest run src/test/epic10
npx vitest run src/test/epic11
npx vitest run src/test/convergence
npx vitest run
npm run ci
```

Финальные проверки:

```text
npx vitest run src/test/epic11/endToEnd.test.ts --reporter=verbose
Select-String -Path src\**\*.ts,src\**\*.tsx -Pattern "REORDER_BLOCKED_PEER|checklistPeers|resolveReorderPolicy|peerCount|getAwareness"
Select-String -Path src\**\*.ts,src\**\*.tsx -Pattern "/v1/notes|/v1/sync|/v1/occurrences|notespaces-yjs-v1"
git diff --stat -- contracts/releases/1.1.0 _bmad-output/implementation-artifacts/measurements.md
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
git status --porcelain
```

Вторая команда: в продовом коде/тестах не должно остаться peer/awareness-политики (допустимы только явные исторические комментарии/страж-объяснения, перечисленные в отчёте); третья: retired v1 note-пути/субпротокол не используются; `measurements.md` — 0 удалений (только добавление); `git status` — только ожидаемые файлы стори. На staging: два устройства/клиента, сценарии §5.3, release-сборка, evidence без контента, `[E11]` и отчёт заполнены; открытых вопросов нет.

## Границы стори и промежуточное состояние

- **Входит:** снятие peer/awareness-политики и продуктового awareness-использования; обновление/удаление collaborative-тестов; новый harness и staging-приёмка; измерения `[E11]`; финальный отчёт/evidence; финальные гейты/границы.
- **Не входит:** изменение backend/контракта/архитектуры/PRD/UI-спек/proposal; возврат совместной правки; новые экраны/зависимости; переписывание исторического отчёта/измерений E10; создание `sprint-status.yaml`; подмена старых golden/фикстур `1.1.0`.
- **Промежуточное состояние:** после S8 эпик закрыт; при отсутствии staging backend/приёмки S8 остаётся открытой, а не закрывается словами.

## Вне объёма

Backend-код/контракт/миграции backend/backend-тесты (внешний поток); production-развёртывание; возврат совместной правки/awareness-UI/peer-guard/merge; новая история версий/серверный черновик; новые экраны/маршруты/таббар/зависимости; изменение общего PRD/архитектуры/spine/UI-спек/proposal; переписывание истории E10; `sprint-status.yaml`; создание `CHECKLIST` из UI; вложения/E2EE/поиск/web.

## Ссылки на AD

- **AD-59** — единый cutover, retired v1 note-пути/субпротокол, контракт 2.0.0.
- **AD-42/AD-44** — v2-кодек/conformance; convergence — robustness, не R7.
- **AD-30/AD-33** — отсутствие awareness как политики; тикет/комната — просмотр/обмен; один сокет.
- **AD-57/AD-56** — эксклюзивная модель; проверка всех сценариев приёмки.
- **AD-50/AD-52/AD-53/AD-39** — границы/UI/наблюдаемость; evidence без контента.
- **AD-38** — типизированные исходы в сценариях/отчёте.

## Задачи (чеклист)

- [x] Удалить peer/awareness-политику из контентного/сессионного/UI-слоёв; оставить awareness только в кодеке/конформансе; сохранить структурную проверку входящего документа и единственную дверь записи.
- [x] Обновить/удалить `collaborationPolicy`, `policy.test`, `epic10` tests/стражи, convergence как robustness; перечислить переписанные ожидания с причиной; не трогать исторические отчёт/измерения/тексты E10.
- [x] Добавить `src/test/epic11` harness/endToEnd для двух клиентов (SQLite/Y.Doc/fake v2-сервер) по сценарию AC4.
- [ ] Провести staging-приёмку двух устройств/клиентов на release-сборке Android по сценариям §5.3; собрать evidence без контента. (**Не выполнено:** нет развёрнутого staging backend 2.0.0 и Android-стенда; не имитировалось.)
- [x] Добавить раздел `[E11]` в `measurements.md` без изменений старых разделов; создать `epic-11-exclusive-editing-final-report.md` и evidence; открытые вопросы — «нет». (локальные части; staging-evidence отсутствует и явно назван в отчёте)
- [x] Проверить отсутствие рабочих v1 note-путей/субпротокола/peer-политики, отсутствие diff в запрещённых артефактах, гейты 0.
- [ ] Коммит `feat(E11-S8): …` (делает разработчик).

## Implementation Notes (E11-S8)

**Статус.** Локальная реализация S8 завершена; `npm run ci` зелёный. Статус — `review`:
staging/Android-приёмка не выполнялась (нет развёрнутого backend 2.0.0 и Android-стенда),
поэтому S8 и эпик **не закрыты**; коммит не создан.

- **Снятие политики.** Удалены `content/checklist/policy.ts` (`resolveReorderPolicy`,
  `REORDER_BLOCKED_PEER`), `realtime/awareness.ts` и продуктивные
  `getAwareness`/`subscribeAwareness`/публикация присутствия. `checklistEditorState`,
  `useChecklistEditor`, `checklistActionState`, `noteSession`, `NoteViewPage` больше не
  читают `peerCount`/`checklistPeers`; перестановка/действия зависят от режима,
  подтверждённого grant/fence и доменных причин. Awareness остался только в
  protocol-кодеке и разборе кадра движком (no-op для продукта).
- **Структурная защита.** Входящая проверка документа (схема v1/дубликат `id`/форма) и
  read-only при коллизии сохранены; коллизия снимается чистым входящим апдейтом,
  закрытием/перезагрузкой, а не presence-сигналом. Единственная дверь `moveItem`
  сохранена.
- **Тесты.** Удалены `policy.test.ts` и `realtime/awareness.test.ts`; переписан
  `collaborationPolicy.test.ts` (S8-стражи отсутствия политики); обновлены
  `epic10Boundaries`, `noteSession`, `checklistEditorState`, `useChecklistEditor`,
  `checklistActionState`, `content/checklist/edit`, `engine`, `epoch`, `local-edit`;
  добавлен `epic11Boundaries.test.ts`. Convergence-тесты сохранены как robustness.
  Перечень переписанных/удалённых ожиданий с причинами — в
  `_bmad-output/implementation-artifacts/epic-11-exclusive-editing-final-report.md` §3.
- **Harness E11.** `src/test/epic11/support.ts` + `endToEnd.test.ts`: два независимых
  клиента (своя SQLite, свой `Y.Doc`, свой `noteSession`) и общий fake v2-сервер
  (lease/fence/savedRevision/SAVE/SAVE_RESULT/SAVED_UPDATE/LEASE_STATE/first-saved-version/
  delete/revoke). 8 тестов: view-first, lease/busy, saved-only observer, Done/release,
  busy delete, гонка+heartbeat+stale fence, офлайн-применение, конфликт-копия, новая
  заметка, отзыв доступа, edit context, ссылка на S7 seed. Ограничения покрытия (шаг 9
  occurrence и шаг 11 seed вынесены в существующие S5/S7 тесты) названы в отчёте.
- **Документы.** Добавлен раздел `[E11]` в `measurements.md` (старые разделы не
  изменялись); создан `epic-11-exclusive-editing-final-report.md`; evidence —
  `evidence/E11-S8-gates.txt`. Открытых вопросов нет; внешние пункты названы
  ограничениями готовности.
- **Проверки.** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — exit 0; 276 test files / 3800 tests; harness `src/test/epic11` — 8 тестов.
  `npx vitest run src/test/epic11` зелёный (~4.1 с, локальный fake-транспорт).
- **Внешние остатки (блокеры закрытия).** Staging-приёмка двух устройств/аккаунтов на
  release-сборке Android по §5.3 не выполнена; staging-evidence отсутствует. Публикация
  backend-контракта 2.0.0 остаётся pending upstream; production не развёрнут.
