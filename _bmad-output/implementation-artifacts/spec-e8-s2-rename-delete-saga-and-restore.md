---
title: 'E8-S2 — Переименование, удаление-сага и восстановление workspace'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
baseline_commit: 'be8f475922a1425f2704c8f1849dab2968cc72a7'
review_loop_iteration: 0
context:
  - '_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S2-rename-delete-saga-and-restore.md'
  - '_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
  - 'contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Общий workspace нельзя переименовать, удалить или восстановить: `ApiClient`
(`src/shared/api/client.ts`) не знает `PATCH`/`DELETE`/`restore`, `buildHeaders` жёстко ставит
`Content-Type: application/json`, `ActiveWorkspaceView` не несёт `lifecycle`, а экрана настроек нет
вовсе. Из-за этого клиент не может ни пройти сагу удаления (`202`/`DELETING`), ни показать `409`
и `410` типизированно.

**Approach:** Прямой онлайн-REST по контракту 1.1.0 (`PATCH` c `application/merge-patch+json` и
`{name, version}`, `DELETE` с обязательным `?version=` → `202`, `POST /restore` с `{version}` и
`Idempotency-Key`), единственный источник статуса — `GET /workspaces/{id}`, решения экрана — чистые
функции `workspaceSettingsState` (сущность) и `workspaceSettingsScreenState` (страница). Сага
клиентом не отменяется, ни одна локальная строка не меняется.

## Boundaries & Constraints

**Always:** онлайн-только (без outbox, без автоповтора, повтор — тот же ключ и то же тело);
`202` — «принято», а не «удалено»; restore только для `TOMBSTONED`; `410` — конец окна;
`lifecycle`/`version` читаются только из `GET /workspaces/{id}`; `PERSONAL` не имеет ни одной
мутации; неизвестный `code`/enum — `Unsupported`, не маппинг; epoch (`getEpoch`) до применения;
слои AD-50 (`pages` не импортируют `shared/lib`); секретов и тел в логах нет.

**Never:** новых таблиц, колонок и миграций (схема v7); второго источника статуса
(`WORKSPACE_LIFECYCLE` в pull); таймера опроса; операции отмены саги; вызовов чистки
(`purge.ts`, `wipe.ts`, `changes.ts`, `SESSION_SCOPED_TABLES`); правок `contracts/`, спины,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`; новых зависимостей.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| RENAME | `SHARED`+`OWNER`, `version=3`, имя «Дача 2» | один `PATCH /workspaces/{id}`, `application/merge-patch+json`, тело ровно `{name,version}`; `200` → `version=4` | `422` — отказ формы, имя не обрезано; `409 CONFLICT` — конфликт + перечитывание, без авто-повтора; `403` — `forbidden` |
| DELETE | `version=3` | один `DELETE /workspaces/{id}?version=3`; `202` + `Workspace(lifecycle=DELETING)` → состояние `deleting` | повторное нажатие не шлёт запрос; `409` показан кодом; отмены саги нет |
| RESTORE при `DELETING` | `lifecycle=DELETING` | запрос **не** уходит, состояние «идёт удаление, восстановление недоступно до `TOMBSTONED`» | серверный `409 WORKSPACE_DELETION_IN_PROGRESS` показан дословно, без повтора |
| RESTORE при `TOMBSTONED` | `lifecycle=TOMBSTONED`, `version=N` | один `POST /workspaces/{id}/restore` с `{version}`, `Idempotency-Key` 16…128, `application/json` → `200` | сеть — повтор с тем же ключом и телом; `409 IDEMPOTENCY_KEY_REUSED` показан и не ретраится; `410 GONE` → `gone` |
| STATUS | экран открыт / жест / foreground | `GET /workspaces/{id}` — единственный источник `lifecycle`/`version` | `404` → `error` с ручным обновлением; таймера нет |
| PERSONAL | `kind=PERSONAL` | ни `PATCH`, ни `DELETE`, ни restore не уходят; в разметке действий нет | серверный `409` показан, клиент не «исправляет» другой операцией |

</frozen-after-approval>

## Code Map

- `src/shared/api/client.ts` — `SendOptions` (`:361–370`) без типа содержимого; `buildHeaders` (`:1210–1230`) ставит `application/json` после слияния заголовков; `send` (`:1253–1319`) принимает `HttpMethod = 'GET' | 'POST'`; образец epoch и `Idempotency-Key` — `createWorkspace` (`:1462–1484`).
- `src/shared/api/transport.ts` — `HttpMethod` только `GET`/`POST`, `http.Request.method` копируется в `fetch` как есть; файл **не менять** (граница эпика) — значит приведение типа метода живёт в `client.ts` с комментарием.
- `src/shared/api/endpoints.ts` — `projectionPaths.workspace(id)` уже есть (E8-S1); `workspaceRestore(id)` и `versionQuery` добавляются сюда же.
- `src/shared/api/errors.ts` — `PROBLEM_CODES` уже содержит `FORBIDDEN`/`CONFLICT`/`WORKSPACE_DELETION_IN_PROGRESS`/`IDEMPOTENCY_KEY_REUSED`/`GONE`; второй словарь не нужен.
- `src/entities/workspace/model/workspaceCapabilities.ts` — модель роли; здесь закрывается долг E8-S1: `lifecycle` входит в набор действий (`DELETING` — ничего, `TOMBSTONED` — только restore).
- `src/entities/workspace/model/useCreateWorkspace.ts` — образец контроллера «намерение, не попытка», `workspaceNameIssue`, `canStartWorkspaceMutation`.
- `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceOperations` с `getEpoch`; четыре новые операции добавляются сюда же.
- `src/pages/workspaces/{model/workspacesScreenState.ts,ui/WorkspacesPage.tsx}` — образец чистого состояния экрана и разметки; здесь появляется вход в настройки общей области.
- `app/note/[noteId]/schedule.tsx` — образец тонкого маршрута с `useLocalSearchParams`; `app/_layout.tsx:129–148` — `Stack.Protected`.
- `src/test/contract/workspaceLifecycleFixtures.test.ts` — транскрипция `workspaceLifecycle`; здесь же исполнение матрицы и счётчики восьми таблиц на настоящей SQLite (`openTestDatabase`).

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/endpoints.ts` — `workspaceRestore(id)`, `versionQuery(version)` — оба собираются из одного литерала `/workspaces`.
- [x] `src/shared/api/types.ts` — `GetWorkspaceInput`, `WorkspaceUpdateInput`, `WorkspaceDeleteInput`, `WorkspaceRestoreInput`, `WorkspaceResult` (`applied: false` при смене поколения).
- [x] `src/shared/api/client.ts` — `SendOptions.contentType`, `buildHeaders` не перетирает явный тип, четыре метода с epoch.
- [x] `src/entities/workspace/model/workspaceCapabilities.ts` — `lifecycle` в наборе действий.
- [x] `src/entities/workspace/model/workspaceSettingsState.ts` — чистое ядро: семь фаз, возможности, отказ, конфликт, `gone`.
- [x] `src/entities/workspace/model/useWorkspaceSettings.ts` — контроллер чтения/rename/delete/restore, ключ намерения, ни одного таймера.
- [x] `src/entities/workspace/index.ts` — публичный API среза.
- [x] `src/pages/workspace-settings/{index.ts,model/workspaceSettingsScreenState.ts,ui/WorkspaceSettingsPage.tsx}` — экран и словарь `testID`.
- [x] `app/workspace/[workspaceId].tsx`, `app/_layout.tsx` — маршрут в защищённой группе.
- [x] `src/pages/workspaces/*` — вход в настройки общей области.
- [x] Тесты: `workspaceSettingsState.test.ts`, `useWorkspaceSettings.test.ts`, `workspaceSettingsScreenState.test.ts`, `client.test.ts` (PATCH/DELETE/restore/Content-Type), `workspaceLifecycleFixtures.test.ts` (исполнение матрицы + count/дайджест), `workspaceSettingsBoundary.test.ts`.
- [x] `steiger.config.ts` — не потребовался: правило `fsd/insignificant-slice` на новые срезы не жалуется (`npm run ci` = 0 без правки конфига).

**Acceptance Criteria:**
- Given `PATCH` c `version=3`, when запрос уходит, then `Content-Type: application/merge-patch+json` и тело ровно `{name, version}`, а `GET` без тела не ставит `Content-Type` вовсе.
- Given `202` + `DELETING`, when пользователь снова просит удаление, then второго `DELETE` нет.
- Given `DELETING`, when просят restore, then `POST /restore` не уходит, а `409 WORKSPACE_DELETION_IN_PROGRESS` показывается дословно.
- Given `TOMBSTONED`, when restore, then ключ идемпотентности один на намерение, `410` даёт `gone`.
- Given локальные строки до/после всех операций, then `COUNT(*)` и дайджест восьми таблиц совпадают, `wipe` не вызван, `applyAccessRevoked` — единственный вызывающий.
- Given `PERSONAL`, then ни одного запроса мутации и ни одного действия в разметке.

## Implementation Notes

Решения, принятые на планировании (не видны пользователю, поэтому не вынесены в Open Questions):
1. **Приведение метода в `client.ts`, а не правка `transport.ts`.** `HttpRequest.method` объявлен
   `'GET' | 'POST'`, а `fetch` принимает любую строку и передаёт её как есть. Приведение типа стоит
   в одном месте — при сборке запроса — с комментарием; граница эпика (`transport.ts` без diff) не
   нарушена, второго типа метода в клиенте нет.
2. **`lifecycle` входит в `workspaceCapabilities`.** Долг E8-S1 (`deferred-work.md`) закрывается
   именно там: `READY` — rename/delete/participants/invite; `DELETING` — ничего; `TOMBSTONED` —
   только restore. Прежнее ожидание «`OWNER` получает все шесть действий» переписано с причиной:
   restore в `READY` сервер не выполняет (контракт: restore — для `TOMBSTONED` в retention).
3. **Один `GET` — один источник статуса.** `WORKSPACE_LIFECYCLE` из pull не подключается;
   `changes.ts` не меняется, поведение «остановить workspace» остаётся как было.
4. **Обновление списка после мутации — отсутствием кэша, а не патчем.** Список читается заново
   при монтировании (AD-51), поэтому «состояние списка обновилось» доказывается тем, что кэша нет.
5. **`409 CONFLICT` на rename — состояние, а не повтор.** Показывается конфликт, затем `GET`;
   нового `PATCH` с подставленной версией нет — повтор только явным действием пользователя.
6. **Восстановление в `READY` не предлагается** (окна ещё нет): `canRestore=false`, причина
   названа текстом. Это же снимает «кнопку, которая гарантированно получит отказ».
7. **Проверка имени — общая с S1 (`workspaceNameIssue`), без нормализации.** Пустое и длиннее 120
   до сервера не уходят; `422` от сервера всё равно показывается (проверено тестом).
8. **`404` на чтении — `error` с ручным обновлением**, а не бесконечный повтор: терминальный класс
   отказа не ретраится ни клиентом, ни экраном.

### Что выяснилось при реализации

9. **`restore` в `READY` не предлагается, но причина у личной области точнее.** Для `SHARED`+`OWNER`
   причина — «восстановление доступно только после `TOMBSTONED`»; для `PERSONAL` — «личная область
   не восстанавливается». Иначе пользователь личной области читал бы про окно, которого у неё нет.
10. **`404` после `restore` переводит фазу в `error`** (а не оставляет `tombstoned`): сервер сказал,
    что области больше нет, и показывать окно retention поверх этого значило бы обещать действие.
11. **Реальный дефект, найденный саморевью: отказ действия был невидим.** `errorText` считался, но
    `errorTestID` существовал только у фаз `forbidden`/`error`, поэтому `409 IDEMPOTENCY_KEY_REUSED`,
    `409 WORKSPACE_DELETION_IN_PROGRESS` и сетевой отказ во время `PATCH`/`DELETE`/restore не
    рисовались. Исправлено отдельным баннером `workspace-settings-failure`.
12. **Второй дефект: `409 CONFLICT` на `DELETE`/`restore` терялся.** Конфликт ставился только в
    ветке переименования. Теперь `afterConflict()` общий для трёх мутаций: показать конфликт,
    перечитать `GET`, не повторять.
13. **Слой `entities/workspace` нельзя импортировать в тесте в node**: индекс среза тянет
    `react-native` через `useActiveWorkspace`. Поэтому хук принимает `appState` снаружи (страница
    передаёт `deviceAppState`), а тест страницы собирает входы литералами — тот же приём, что в
    `workspacesScreenState.test.ts` (E8-S1).
14. **Приведение метода живёт в `client.ts`.** `HttpRequest.method` объявлен `'GET' | 'POST'`, а
    `transport.ts` менять запрещено; `fetch` принимает строку и передаёт её как есть, поэтому
    `method: method as HttpMethod` стоит ровно в одном месте и подписан комментарием.
15. **`steiger.config.ts` не правился**: `fsd/insignificant-slice` на `pages/workspace-settings` не
    жалуется, а `local/pages-no-shared-lib` остаётся включённым и зелёным.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана). Промпты и способ
исполнения — `_bmad-output/implementation-artifacts/evidence/E8-S2-review-prompts.md`.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | `409 IDEMPOTENCY_KEY_REUSED`, `409 WORKSPACE_DELETION_IN_PROGRESS` и сетевой отказ действия считались в `errorText`, но `errorTestID` был `null` вне фаз `forbidden`/`error` → баннер не рисовался (blind-hunter) | high | patch | Проверено по `workspaceSettingsScreenState.ts`: `isFailureBanner` не влиял на `errorTestID`, а страница рисует отказ только при нём. Исправлено: `failureText`/`failureCode`/`showFailureRetry` и баннер `workspace-settings-failure`; тесты «отказ действия виден в прочитанном состоянии» и «сетевой отказ предлагает повтор». |
| 2 | `409 CONFLICT` на `DELETE`/`restore` не показывался: конфликт ставился только в ветке переименования, а `errorText` для `kind: 'conflict'` подавлен (edge-case) | high | patch | Проверено: `remove`/`restore` вызывали `fail()` → `failure.kind = 'conflict'` → `errorText` null, `conflict` false. Исправлено общим `afterConflict()` (показать, перечитать `GET`, не повторять); тесты «409 на удалении» и «409 CONFLICT на восстановлении». |
| 3 | `403` на переименовании не был прогнан через контроллер (только через классификатор) — заявленное AC2 «состояние `workspace-forbidden`» держалось на одной ветке (verification-gap) | medium | patch | Добавлен тест «403 на переименовании — forbidden»; `phaseOf` отдаёт `forbidden` по `failure.kind`, тест зелёный. |
| 4 | `410` на `GET` (а не только на `restore`) не был покрыт: окно «закрывается» только при восстановлении (verification-gap) | medium | patch | Добавлен тест «410 на чтении закрывает окно: gone»; `expired` ставится в `fail()` для любого `GONE`. |
| 5 | `404` после `restore` оставлял фазу `tombstoned` и предлагал окно, которого сервер не подтверждает (edge-case, прямое требование AC5) | medium | patch | `phaseOf` возвращает `error` при `failure.kind === 'not-found'`; тесты в модели и контроллере. |
| 6 | «`refresh()` сбрасывает `expired`, поэтому `gone` может снова стать `tombstoned`» (blind-hunter) | false | — | `expired` снимается только **применённым** `GET`; ответ `200` — это серверное утверждение, что область читается. Доказательство обратного не найдено: `410` остаётся липким при неудачных чтениях. |
| 7 | «`restoreIntent` не сбрасывается при смене версии — повтор уйдёт с устаревшей версией» (blind-hunter) | false | — | AC5 требует повтор **с тем же телом**; сброс намерения сделал бы из повтора другую операцию (`IDEMPOTENCY_KEY_REUSED`). Ключ и версия фиксируются вместе намеренно. |
| 8 | «`canCreateNotes: false` в `DELETING`/`TOMBSTONED` может сломать список заметок» (blind-hunter) | false | — | `canCreateNotes` не имеет продуктового потребителя: `Select-String` по `src`/`app` находит только строки списка и тесты; экран списка заметок его не читает. |
| 9 | Текст отказа показывается и у формы переименования, и в общем баннере (blind-hunter) | low | reject | Косметика: сообщение одно и то же, ошибочного решения из дублирования не следует; правка добавляла бы ветки без пользы. |
| 10 | Страж «нет таймеров» из стори находит `setTimeout` в `projectionTrigger.test.ts` (verification-gap к формулировке AC6) | false | — | Это предсуществующий тест E2-S3 (`setTimeout(resolve, 0)` — слив микрозадач, не опрос); продуктовый код среза пуст (0 совпадений), что и проверяет `workspaceSettingsBoundary`. Отношение к срезу не подтверждено — AC6 не нарушен. |
| 11 | Проводка foreground (`AppState` → `refresh`) не покрыта поведенческим тестом (verification-gap) | medium (unverified) | defer | Рендерера хука в стеке нет; сам `refresh` покрыт контроллером. Запись добавлена в `deferred-work.md` с тем, что закроет пункт. |
| 12 | «После переименования список перечитывается» доказано только отсутствием кэша (verification-gap) | low (unverified) | defer | Следствие архитектуры (контроллер списка создаётся на монтирование), поведенческая проверка требует рендерера навигации. Запись добавлена в `deferred-work.md`. |
| 13 | `versionQuery` не проверяет диапазон `version ≥ 1` (blind-hunter) | false | — | Клиент по контракту передаёт значение как есть и не «исправляет» вызывающего; `version` берётся из подтверждённого `Workspace` (`minimum: 1`). Валидация была бы вторым источником правды. |

Сводка: `patch` — 5 находок (все внесены, тесты зелёные), `defer` — 2 (записаны в
`deferred-work.md`), `false` — 4, `low/reject` — 1, `maybe-false` — 0. Loopback не потребовался:
`intent_gap` и `bad_spec` пусты.

## Verification

**Commands:**
- `npx tsc --noEmit` — 0
- `npx oxlint` — 0
- `npx steiger ./src` — 0
- `npx vitest run` — 0
- `npm run ci` — 0
- `Select-String -Path src\shared\api\client.ts -Pattern "merge-patch\+json|contentType"` — тип содержимого назван в клиенте
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "cancel|undelete|restore.*cancel"` — пусто (сага не отменяется)
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "setInterval|setTimeout"` — пусто (таймера нет)
- `Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "applyAccessRevoked"` — объявление, определение и ровно один продуктовый вызывающий
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто
