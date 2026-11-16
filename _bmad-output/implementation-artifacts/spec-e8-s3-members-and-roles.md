---
title: 'E8-S3 — Участники и роли: список, удаление, 403 как состояние'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '6644cc07062151dd7caf31405426d7c956164971'
context:
  - '_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S3-members-and-roles.md'
  - '_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
  - 'contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** В клиенте нет ни одной операции с участниками: `ApiClient` не знает `/members`
(`src/shared/api/endpoints.ts` не содержит пути, `src/shared/api/types.ts` не выводит
`WorkspaceMember`), а на экране настроек (`pages/workspace-settings`, E8-S2) нет секции участников.
Владелец не может убрать участника, а участник не видит, что именно ему недоступно.

**Approach:** Прямой онлайн-REST по контракту 1.1.0: `GET /workspaces/{id}/members` → `{ items }`
без пагинации и `DELETE /workspaces/{id}/members/{userId}` → `204` (без тела и без `Idempotency-Key` —
контракт его не объявляет). Список живёт в React-модели секции (`membersState` + хук
`useWorkspaceMembers`), в SQLite не пишется; `403` — отдельное состояние экрана, а не пустой список;
себя владелец не удаляет (`canRemoveMember` с причиной `self`).

## Boundaries & Constraints

**Always:** онлайн-только (ни одной строки `outbox`, ни одного авторетрая; повтор — жест пользователя);
`403` типизирован и **показан**, скрытая по роли кнопка и `403` — разные состояния с разными `testID`;
неизвестный `code`/enum — `Unsupported`, не маппинг (AD-38); ответ старого поколения отбрасывается по
`getEpoch` до разбора; неизвестный элемент (`workspaceId`/`userId`/`email`/`role`/`joinedAt`) — нарушение
контракта (`invalid-response`), а не «строка с дырками»; `userId` — ключ и идентификатор действия, но не
текст строки; email участника не попадает ни в лог, ни в текст отказа, ни в имя теста (AD-39).

**Never:** новых таблиц, колонок и миграций (схема v7), записи участников в SQLite, правок `changes.ts`
(вид `MEMBERSHIP_UPSERT` остаётся `classified`), `wipe`, `purge`, `SESSION_SCOPED_TABLES`,
`applyAccessRevoked`; правок `contracts/`, спины, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`; новых зависимостей; `Idempotency-Key` у удаления участника; смены роли участника и
передачи владения (контракт 1.1.0 их не описывает); приглашений (E8-S4).

**Решение планирования (принято автономно, пользователь его увидит):** секция участников существует
только у `SHARED` в `READY`. В `DELETING`/`TOMBSTONED` её нет вовсе — экран настроек уже показывает строку
состояния (сага/надгробие), а список, из которого нельзя ничего сделать, был бы приглашением к `409`.
`409 WORKSPACE_DELETION_IN_PROGRESS`, пришедший по гонке, всё равно показывается кодом и гасит действия.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| LIST | `SHARED`+`READY`, `200 {items:[…]}` | один `GET …/members` без `limit`/`cursor`; строки: `email`, `role`, `joinedAt`; `userId` только ключ | `invalid-response` при нарушении формы — состояние `error` |
| EMPTY | `200 {items: []}` | состояние `empty` («участников нет»), не ошибка | ручного повтора нет: читать нечего |
| READ-403 | `403 FORBIDDEN` на чтении | `forbidden` с объяснением, а не `empty` | повтора нет; `403` серверный, роль клиента его не отменяет |
| MEMBER-ROLE | текущий пользователь `MEMBER` | `GET` всё равно уходит; `workspace-member-remove` не рисуется ни в одной строке | роль объяснена текстом секции; `403` — отдельное состояние |
| REMOVE-204 | `OWNER`, чужой `userId`, `204` | ровно один `DELETE` без тела/ключа, затем перечитывание `GET` | повторное нажатие до ответа второго запроса не шлёт |
| REMOVE-4xx | `403`/`404`/`409`/`503` | `403` — «недостаточно прав»; `404` — перечитывание списка; `409` — конфликт показан; `503` — отказ с ручным повтором | ни один код не ретраится: `shouldRetry` ретраит только `GET` |
| DELETE-IN-PROGRESS | `409 WORKSPACE_DELETION_IN_PROGRESS` | код показан дословно, действия погашены | авторетрая нет |
| SELF | строка с `userId === Workspace.ownerId` | действия нет, запрос не отправляется | `canRemoveMember` → запрет с причиной `self`; серверный `403`/`409` всё равно показывается |
| PERSONAL | `kind = PERSONAL` | секции нет, `GET …/members` не отправляется, пустой список не имитируется | — |
| STALE-EPOCH | смена поколения посреди запроса | ответ не применяется: ни строк, ни отказа | `applied: false` |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `projectionPaths` (`:56–81`) с одним литералом `/workspaces`; `members(id)`/`member(id, userId)` добавляются туда же.
- `src/shared/api/client.ts` — `ApiClient` (`:266–447`), разбор формы `parsePage`/`isWorkspace` (`:582–649`), `send` (`:1366–1436`) уже принимает `DELETE`; образец epoch-сверки — `getWorkspace` (`:1603–1618`), образец разбора без пагинации — `parseOccurrenceListPage` (`:1021–1046`).
- `src/shared/api/types.ts` — только алиасы `components['schemas']` (`:33`), `WorkspaceResult` (`:209–211`); `WorkspaceMember` не выведен.
- `src/shared/api/errors.ts` — `PROBLEM_CODES` содержит `FORBIDDEN`/`NOT_FOUND`/`CONFLICT`/`WORKSPACE_DELETION_IN_PROGRESS`/`SERVICE_UNAVAILABLE`; второй словарь не нужен.
- `src/entities/workspace/model/workspaceCapabilities.ts` — `canManageMembers` (`:62`) = `SHARED`+`READY`+`OWNER`; решение о секции берётся отсюда, а не из JSX.
- `src/entities/workspace/model/workspaceSettingsState.ts` — образец чистого ядра: фазы, `describeWorkspaceSettingsFailure`, тексты в модели (`:146–182`), `blockedFailure` (`:200`).
- `src/entities/workspace/model/useWorkspaceSettings.ts` — образец контроллера (`:111–433`): `useSyncExternalStore`, `pending`, dispose, «одно действие за раз», epoch через `applied: false`.
- `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceLifecycleOperations` (`:128–139`); группа операций участников добавляется сюда же.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — словарь `testID` (`:30–107`), решение экрана (`:307–418`).
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — разметка (`:101–402`), `useSession()` даёт `state` и `userId` (принципал).
- `src/test/__tests__/workspaceSettingsBoundary.test.ts` — образец статического стража; он же **запрещает** `console.`, `cancel`/`undelete`, `setTimeout`/`setInterval`, `outbox` и `shared/lib` в этих срезах.
- `src/test/contract/workspaceLifecycleFixtures.test.ts` — образец настоящей SQLite (`openTestDatabase`) и `SESSION_SCOPED_TABLES`/`LATEST_SCHEMA_VERSION` в тесте.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/endpoints.ts` — `projectionPaths.members(id)`, `projectionPaths.member(id, userId)` — один литерал `/workspaces`, оба значения кодируются.
- [x] `src/shared/api/types.ts` — `WorkspaceMember`, `WorkspaceMembersPage`, `ListWorkspaceMembersInput`, `WorkspaceMembersResult`, `RemoveWorkspaceMemberInput`, `RemoveWorkspaceMemberResult`.
- [x] `src/shared/api/client.ts` — `listWorkspaceMembers`/`removeWorkspaceMember`, `isWorkspaceMember`/`parseWorkspaceMembers`, epoch до разбора; `DELETE` без тела и без ключа.
- [x] `src/shared/api/index.ts` — ре-экспорт новых типов.
- [x] `src/entities/workspace/model/membersState.ts` — `loading | ready | empty | forbidden | error`, `canRemoveMember` (`owner-only`/`self`/`unsupported`), `describeWorkspaceMembersFailure`, строки модели.
- [x] `src/entities/workspace/model/useWorkspaceMembers.ts` — контроллер (чтение, удаление, `pendingUserId`, перечитывание после `204`) и хук.
- [x] `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceMemberOperations`.
- [x] `src/entities/workspace/index.ts` — публичный API среза.
- [x] `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — `visible` секции + `membersSectionState` (строки, пусто/`403`/`error`/конфликт, `testID`).
- [x] `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — секция монтируется только при `visible`, поэтому `PERSONAL` не шлёт запрос.
- [x] `src/pages/workspace-settings/index.ts` — ре-экспорт.
- [x] Тесты: `membersState.test.ts`, `useWorkspaceMembers.test.ts`, `membersSection.test.ts`, раздел members в `client.test.ts`, `src/test/__tests__/membersBoundary.test.ts` (+ count восьми таблиц на настоящей SQLite).
- [x] Переписанное ожидание: `workspaceSettingsScreenState.test.ts:193` `toHaveLength(13)` → `23`, потому что AC8 этой стори добавляет десять `testID` в тот же обязательный минимум.

**Acceptance Criteria:**
- Given `200 {items}`, when экран открыт, then один `GET` без query, по строке на участника, `userId` не текстом, а `email`/`role`/`joinedAt` — да.
- Given `items: []`, then `workspace-members-empty`, а не ошибка; повторное открытие снова шлёт `GET`.
- Given `MEMBER`, then `GET` уходит, `workspace-member-remove` нет ни в одной строке, и это отдельный тест от «`403` показан».
- Given `403` на чтении, then `workspace-members-forbidden`, а не пустой список.
- Given `204` на удаление, then один `DELETE` без тела и без `Idempotency-Key`, затем `GET`; второе нажатие до ответа запроса не шлёт.
- Given строку владельца, then действия нет и запрос с этим `userId` не отправляется; `canRemoveMember` отдаёт причину `self`.
- Given `kind = PERSONAL`, then секции нет и `GET …/members` не отправлен.
- Given удаление, then `COUNT(*)` локальных таблиц до/после совпадает, `wipe` не вызван, схема v7.

## Implementation Notes

Решения, принятые на планировании (не видны пользователю как выбор, поэтому не вынесены в
Open Questions):

1. **Секция — отдельный компонент, а не блок разметки экрана.** Хук нельзя вызывать условно, а
   `PERSONAL` обязан не слать запрос; поэтому видимость решает `workspaceSettingsScreenState`
   (`members.visible`), и только при `true` монтируется компонент с хуком. «Нет запроса» следует
   из архитектуры, а не из флага внутри хука.
2. **Две чистые функции одного модуля.** `workspaceSettingsScreenState` отвечает за фазу экрана
   («кто здесь»), `membersSectionState` — за секцию («что в ней видно, когда она смонтирована»).
   Словарь `testID` при этом один.
3. **Текст запрета приезжает из модели строки.** Страница не импортирует
   `entities/workspace` во время исполнения: её состояние проверяется в node, а индекс среза тянет
   `react-native` через `useActiveWorkspace`. Поэтому `blockedText` считается в модели
   (`membersState.ts`), а `membersSectionState` только передаёт его в разметку.
4. **`joinedAt` показывается строкой контракта.** Клиент не пересчитывает даты сервера в
   локальную зону (AD-14/AD-40) и не изобретает формат.
5. **Предел фазы: `409` не стирает список.** Отказ чтения заменяет строки, отказ действия — нет:
   сервер уже отдал данные, и один `403` на удалении не повод их прятать.

### Что выяснилось при реализации

6. **Код сервера печатался дважды.** Тексты отказов содержали код в скобках, а разметка
   добавляла код ещё раз. Исправлено: тексты без кода, код — отдельной строкой `Код: …`
   (`forbiddenCode`/`errorCode`/`conflictCode` в виде секции), тесты обновлены.
7. **Ложная причина локального запрета.** После `409 WORKSPACE_DELETION_IN_PROGRESS` повторное
   нажатие объяснялось «незнакомой ролью», а не идущей сагой. Исправлено в контроллере.
8. **Заголовок отказа действия врал.** «Не удалось прочитать участников» стоял и над отказом
   удаления; теперь для действия заголовок «Не удалось убрать участника».
9. **`204` стал обязательным.** Контракт объявляет у `DELETE` ровно `204`; любой другой `2xx`
   теперь `invalid-response`, а не «удалено».
10. **Второго источника `online` нет.** Страница больше не передаёт `settings.online` в секцию:
    `online` берётся у того же хука, который начинает мутацию.
11. **`epic-8-context.md` создан.** Файла не было (E8-S1/S2 его не оставляли), а шаг 01 требует
    его наличия для эпической стори; собран inline из `epics.md` по `compile-epic-context.md`.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана, осталось 0). Промпты и
способ исполнения — `_bmad-output/implementation-artifacts/evidence/E8-S3-review-prompts.md`.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | Код сервера печатался дважды: текст отказа уже содержал `(409 …)`, а разметка добавляла `(CODE)` (blind-hunter) | medium | patch | Проверено по `membersState.ts` (`FAILURE_TEXTS`) и `WorkspaceSettingsPage.tsx`. Исправлено: тексты без кода, код отдельной строкой; `forbiddenCode` в виде секции; тесты «код отдельным полем, а не склейкой». |
| 2 | После `409 WORKSPACE_DELETION_IN_PROGRESS` повторное нажатие объяснялось «незнакомой ролью» вместо идущей саги (edge-case) | medium | patch | Ветка `!row.canRemove` не смотрела на `deletionInProgress`. Исправлено; тест «второй запрос не уходит и причина названа сагой». |
| 3 | Заголовок «Не удалось прочитать участников» стоял над отказом удаления (blind-hunter) | low | patch | `errorTitle` не зависел от `failureScope`. Добавлен `memberRemoveErrorTitle`; тест на 503. |
| 4 | Два источника `online`: страница передавала `settings.online`, хук считает свой (edge-case) | low | patch | Убран проп; секция берёт `members.online`; tsc/тесты зелёные. |
| 5 | `removeWorkspaceMember` принимал любой `2xx` за успех, хотя контракт объявляет только `204` (verification-gap) | medium | patch | Добавлена проверка статуса → `invalid-response`; клиентский тест на 204 и на отсутствие тела. |
| 6 | «`403` на удалении стирает список» (blind-hunter) | false | — | Фаза зависит только от отказа чтения (`failureScope === 'read'`); тест «403 на удалении не стирает список» это фиксирует. |
| 7 | «`409` не будет виден, потому что в `DELETING` секции нет» (edge-case) | false | — | `409` приходит по гонке, пока секция смонтирована (`READY`), и показывается строкой `workspace-member-conflict`; после перехода в `DELETING` экран уже показывает строку состояния саги (E8-S2). Тест контроллера покрывает сам `409`. |
| 8 | «`GET …/members` может вернуть `nextCursor`, который клиент потеряет» (verification-gap) | false | — | У операции нет ни `limit`, ни `cursor`, ни `nextCursor` (`openapi.yaml:351–372`); «страница» — весь список, второй запрос не предусмотрен контрактом. |
| 9 | «`canRemoveMember` с `currentUserId = null` разрешит владельцу удалить себя» (edge-case) | false | — | Проверка `member.userId === workspace.ownerId` идёт до `currentUserId`; тест «строка владельца — причина self» не зависит от принципала. |
| 10 | «`deletionInProgress` не снимается — экран застрянет» (blind-hunter) | false | — | Снять его может только серверное подтверждение, которого в контракте нет; повторный вход в экран создаёт новый контроллер, а состояние саги объясняет строка `DELETING`. |
| 11 | «`joinedAt` надо форматировать по-человечески» (blind-hunter) | low | reject | Косметика ценой второго источника правды о дате: клиент не пересчитывает даты сервера (AD-14/AD-40). Правка добавила бы зависимость от локали без требования. |
| 12 | Проводка «монтирование → `open()` → `GET`», «повторное открытие → новый `GET`» и нажатие кнопки не покрыты поведенческим тестом (verification-gap) | medium (unverified) | defer | Рендерера в стеке нет; контроллер и страж покрывают части. Запись добавлена в `deferred-work.md`. |
| 13 | Соответствие `testID` ↔ видимый текст (email/role/joined, код, пусто) не доказано рендером (verification-gap) | low (unverified) | defer | Страж подтверждает словарь и `IDS.*`, но не рендер. Запись добавлена в `deferred-work.md`. |

Сводка: `patch` — 5 находок (все внесены, затронутые тесты зелёные), `defer` — 2 (записаны в
`deferred-work.md`), `false` — 5, `low/reject` — 1. Loopback не потребовался: `intent_gap` и
`bad_spec` пусты.

## Design Notes

Почему секция — отдельный компонент внутри страницы: хук нельзя вызывать условно, а `PERSONAL` обязан не
слать запрос. Видимость решает чистая функция (из `workspaceCapabilities`), и только при `true` монтируется
подкомпонент с хуком — так «нет запроса» следует из архитектуры, а не из `enabled`-флага внутри хука.

Почему две чистые функции одного модуля: `workspaceSettingsScreenState` отвечает за фазу экрана (кто вообще
здесь), `membersSectionState` — за секцию (что в ней видно, когда она смонтирована). Обе живут в одном
модуле, поэтому словарь `testID` остаётся один.

Почему `joinedAt` показывается строкой контракта: клиент не пересчитывает даты сервера в локальную зону
(AD-14/AD-40 — тот же принцип, что и у `localDate`), а формат RFC 3339 — это то, что подтвердил сервер.

## Verification

**Commands:**
- `npx tsc --noEmit` — 0
- `npx oxlint` — 0
- `npx steiger ./src` — 0
- `npx vitest run src/entities/workspace` / `src/pages/workspace-settings` / `src/shared/api` — 0
- `npx vitest run` — 0
- `npm run ci` — 0
- `Select-String -Path src\entities\workspace\model\useWorkspaceMembers.ts -Pattern "Idempotency-Key"` — пусто
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\.|email\s*\+|JSON.stringify\(.*email"` — пусто
- `Get-ChildItem src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"` — пусто
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто

**Результат (см. `evidence/E8-S3-members-gates.txt`):** `tsc` — 0, `oxlint` — 0 ошибок на 518
файлах, `steiger` — «No problems found», `vitest run` — 201 файл / 2562 теста, `npm run ci` — 0.
Один промежуточный полный прогон уронил `schedulesRepository.test.ts` под нагрузкой (не файл этой
стори); изолированно и на повторном прогоне — зелено, число в evidence воспроизведено.
