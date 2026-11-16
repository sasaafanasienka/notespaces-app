---
title: 'E8-S4 — Приглашения: создание, список владельца и отзыв без токена в ответе'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '9ad349f7f77c913c29cd8122c2672ee09274876b'
context:
  - '_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S4-invitations-create-list-revoke.md'
  - '_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
  - 'contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** В клиенте нет ни одной операции с приглашениями: `ApiClient` не знает `/invitations`,
`projectionPaths` не содержит путей, `Invitation` контракта не выведен в
`src/shared/api/types.ts`, а на экране настроек (`pages/workspace-settings`, E8-S3) нет секции
приглашений. Владелец не может пригласить email, увидеть ожидающие приглашения и отозвать
ошибочный адрес.

**Approach:** Прямой онлайн-REST по контракту 1.1.0: `POST …/invitations` (тело ровно `{email}`,
`Idempotency-Key` из намерения → `201`), `GET …/invitations` (`{items}`, только `OWNER`; `403` —
состояние, а не пустой список) и `DELETE …/invitations/{invitationId}` (`204` = «revoked or
already inactive», без тела и без ключа). Список живёт в React-модели секции (`invitationsState` +
`useWorkspaceInvitations`), в SQLite не пишется; форма проверяет ровно `AsciiEmail` (≤ 320,
`\x21–\x7E`, один `@`) без нормализации и без новых зависимостей; токен приглашения клиент не
получает, не собирает из `id` и не показывает.

## Boundaries & Constraints

**Always:** онлайн-только (ни одной строки `outbox`, ни одного авторетрая; повтор — жест
пользователя с тем же ключом и тем же телом); `403` типизирован и **показан**; неизвестный
`code`/enum — `Unsupported`, не маппинг (AD-38); ответ старого поколения отбрасывается по
`getEpoch` **до разбора** (AD-36), `401` — один single-flight refresh и одна переигровка с тем же
ключом и телом; элемент без обязательного поля контракта — `invalid-response`, а не «строка с
дырками»; `status` показывается как есть, подпись не меняет значение; `email`, токен и тела
запросов не логируются и не попадают в тексты отказов и имена тестов (AD-39).

**Never:** новых таблиц, колонок и миграций (схема v7); записи приглашений в SQLite; правок
`changes.ts`, `wipe.ts`, `purge.ts`, `SESSION_SCOPED_TABLES`, `applyAccessRevoked`; правок
`contracts/`, спины, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`; новых
зависимостей (email-валидаторы, UI-киты, `@tanstack`); отправки почты (`mailto:`, внешние URL),
magic link и сборки ссылки `notespaces://invite?token=…`; кнопки «скопировать ссылку» (контракт не
возвращает токен владельцу); приёма приглашения (E8-S5); вызова `wipe`/`purge` и любого удаления
локальных строк.

**Решение планирования (принято автономно, пользователь его увидит):** секция приглашений
существует только у `SHARED` в `READY` — тем же правилом, что секция участников (E8-S3). В
`DELETING`/`TOMBSTONED` её нет вовсе: экран уже показывает состояние саги, а список и форма,
которые гарантированно получат `409`, были бы обещанием действия. `409
WORKSPACE_DELETION_IN_PROGRESS`, пришедший по гонке, всё равно показывается кодом и гасит
действия до смены статуса.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| EMAIL-OK | `friend@example.com`, `a.b+tag@ex.co` | `invitationEmailIssue` → `null`, форма разрешает отправку | значение не нормализуется: регистр, `+`, точки и края — как ввёл пользователь |
| EMAIL-BAD | пустая, 321 символ, пробел, табуляция, кириллица, `a@@b` | типизированный код `empty` / `too-long` / `not-ascii` / `at-count` | запрос не отправляется; обрезки и `trim` нет — обрезанное значение это другой email |
| CREATE-201 | валидный email, `OWNER`, `201` | ровно один `POST` с телом `{"email":…}`, `Content-Type: application/json`, `Idempotency-Key` 16…128; разбор `Invitation`; перечитывание `GET` | `201` обязателен: другой `2xx` — `invalid-response` |
| CREATE-RETRY | сеть на первом `POST`, повтор | тот же ключ и то же тело; новый ключ — только после успеха или при смене email | авторетрая нет: повтор — жест |
| CREATE-409-REUSED | `409 IDEMPOTENCY_KEY_REUSED` | код показан пользователю | ключ не меняется «на удачу», второго запроса нет |
| CREATE-422 | `422 VALIDATION_FAILED` | отказ формы с кодом | email не подменяется и не «исправляется» |
| CREATE-401 | `401` | один refresh и ровно одна переигровка того же тела с тем же ключом | второго refresh нет |
| DELETING | `409 WORKSPACE_DELETION_IN_PROGRESS` на создании или отзыве | «workspace удаляется», действия погашены | авторетрая нет; другое намерение не «обходит» отказ |
| LIST-200 | `200 {items:[…]}` | строки: `email`, `status`, `expiresAt`, `createdAt`; неизвестный `status` → `Unsupported`, не `PENDING` | `invalid-response` при нарушении формы — фаза `error` |
| LIST-EMPTY | `200 {items: []}` | `workspace-invitations-empty` («ожидающих приглашений нет») | это не ошибка; повторного запроса нет |
| LIST-403 | `403 FORBIDDEN` (не владелец) | `workspace-invitations-forbidden` с объяснением; форма создания не предлагается | список не подменяется пустотой; повтора нет |
| READ-404/409 | `404 NOT_FOUND`, `409 CONFLICT` | типизированный отказ с кодом | `409 CONFLICT` — конфликт, а не «повторим» |
| REVOKE-204 | строка приглашения, `204` | ровно один `DELETE` без тела и без ключа, затем перечитывание списка | второй запрос по той же строке до завершения первого не уходит |
| REVOKE-4xx | `403`/`404`/`409` | код показан; `404` перечитывает список | `shouldRetry` ретраит только `GET` — ни один код не повторяется |
| STALE-EPOCH | смена поколения посреди запроса | `applied: false`: ни строк, ни отказа не применяется | — |
| OFFLINE | сессия не `AUTHENTICATED` | запрос не отправляется, экран говорит «нужно соединение» | локальный запрет не выдаётся за отказ сервера (AD-48) |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `projectionPaths` (`:56–103`): один литерал `/workspaces`, оба значения кодируются; `invitations(id)`/`invitation(id, invitationId)` добавляются туда же, второго литерала не появляется.
- `src/shared/api/types.ts` — только алиасы `components['schemas']` (`:224`) и результат-ветки `applied:false|true` (`:209–211`, `:251–253`); `Invitation` контракта (`openapi.yaml:1089–1099`) не выведен.
- `src/shared/api/client.ts` — `ApiClient` (`:272–482`); `parseWorkspaceMembers` (`:718–737`) — образец `{items}` без пагинации; `createWorkspace` (`:1667–1689`) — образец ключа из входа и epoch-сверки до разбора; `removeWorkspaceMember` (`:1781–1800`) — образец `204` без тела.
- `src/shared/api/index.ts` — ре-экспорт (`:82–130`).
- `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceApiClient` (`:112`), `createWorkspaceMemberOperations` (`:168`); группа приглашений добавляется рядом.
- `src/entities/workspace/model/useCreateWorkspace.ts` — ключ намерения (`intent ??=`, `:368`), `canStartWorkspaceMutation` (`:63`), `createUlid` из `shared/lib/core`.
- `src/entities/workspace/model/membersState.ts` — образец чистого ядра: фазы (`:404`), `describeWorkspaceMembersFailure` (`:159`), тексты в модели (`:93–126`), `blockedMembersFailure` (`:144`).
- `src/entities/workspace/model/useWorkspaceMembers.ts` — образец контроллера: `useSyncExternalStore`, `pendingUserId`, `inFlight`, `dispose`, перечитывание после успеха (`:206–291`).
- `src/entities/workspace/model/workspaceCapabilities.ts` — `canInvite` (`:181`) уже объявлен (`SHARED`+`READY`+`OWNER`); второй предикат роли не заводится.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — словарь `testID` (`:36–116`), обязательный минимум (`:124–151`), `membersSectionState` (`:589–682`) — образец секции; `WorkspaceSettingsScreenView` (`:283–321`).
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — `WorkspaceMembersSection` (`:72–230`) — образец секции-компонента; `useSession()` даёт `state` и `userId`; `ID TEXTS` читаются из модели.
- `src/test/__tests__/membersBoundary.test.ts` — образец статического стража: словарь `testID`, слои, `console.`, `outbox`, `wipe`, `COUNT(*)`+дайджест на настоящей SQLite (`:307–387`).
- `src/test/contract/workspaceLifecycleFixtures.test.ts` — `lifecycleClient` (`:371`), `lifecycleProblem` (`:408`), `lifecycleWorkspace` (`:390`); тест `:505–526` сейчас объявляет операции приглашений чужими этой стори — он переписывается.
- `src/shared/api/__tests__/client.test.ts` — `makeHarness` (`:41`), раздел участников (`:1582–1772`) — образец раздела для приглашений.
- `src/shared/api/__tests__/fakeTransport.ts` — `FakeTransport`, записи запросов (заголовки и тело) для проверки ключа и тела.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/endpoints.ts` — `projectionPaths.invitations(workspaceId)`, `projectionPaths.invitation(workspaceId, invitationId)` — один литерал `/workspaces`, оба значения кодируются.
- [x] `src/shared/api/types.ts` — `Invitation`, `InvitationPage`, `CreateInvitationInput`, `ListWorkspaceInvitationsInput`, `WorkspaceInvitationsResult`, `CreateInvitationResult`, `RevokeWorkspaceInvitationInput`, `RevokeWorkspaceInvitationResult`.
- [x] `src/shared/api/client.ts` — `createWorkspaceInvitation` (тело ровно `{email}`, ключ из входа, `201` обязателен), `listWorkspaceInvitations` (`parseWorkspaceInvitations` по форме `Invitation`), `revokeWorkspaceInvitation` (`204` обязателен, без тела и ключа); epoch-сверка до разбора во всех трёх.
- [x] `src/shared/api/index.ts` — ре-экспорт новых типов.
- [x] `src/entities/workspace/model/invitationEmail.ts` — `INVITATION_EMAIL_MAX_LENGTH = 320`, `invitationEmailIssue` с кодами `empty`/`too-long`/`not-ascii`/`at-count`, без нормализации и `trim`.
- [x] `src/entities/workspace/model/invitationsState.ts` — `loading|ready|empty|forbidden|error`, статусы как есть + подпись, `Unsupported`, `describeWorkspaceInvitationsFailure`, `createInvitationIntent`.
- [x] `src/entities/workspace/model/useWorkspaceInvitations.ts` — контроллер (чтение, ввод email, создание с ключом намерения, отзыв по строке, `pending`, перечитывание) и хук.
- [x] `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceInvitationOperations`.
- [x] `src/entities/workspace/index.ts` — публичный API среза.
- [x] `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — `invitations.visible`, `invitationsSectionState`, тексты и 12 `testID` AC9.
- [x] `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — секция монтируется только по `view.invitations.visible`.
- [x] `src/pages/workspace-settings/index.ts` — ре-экспорт.
- [x] Тесты: `invitationEmail.test.ts` (16), `invitationsState.test.ts` (30), `useWorkspaceInvitations.test.ts` (26), `invitationsSection.test.ts` (23), раздел приглашений в `client.test.ts` (21), `invitationsBoundary.test.ts` (18), исполнение фикстуры `workspaceLifecycle` для приглашений (+1).
- [x] Переписанные ожидания с причиной: `workspaceSettingsScreenState.test.ts` — обязательный минимум `testID` 23 → 35 (AC9 добавляет 12); `workspaceLifecycleFixtures.test.ts:505` — «сами операции — E8-S4/S5» больше не верно, `createInvitation`/`revokeInvitation` исполняются.

**Acceptance Criteria:**
- Given `AsciiEmail` и валидный ввод, when проверка формы, then код `null`; given пустую строку, 321 символ, пробел, табуляцию, кириллицу или два `@`, then типизированный отказ, а значение не нормализуется.
- Given валидный email и `OWNER`, when отправка, then ровно один `POST …/invitations` с телом `{email}` и `Idempotency-Key` 16…128, `201` разобран как `Invitation`, список перечитан запросом.
- Given сетевой отказ, when повтор, then тот же ключ и то же тело; given `409 IDEMPOTENCY_KEY_REUSED`, then код показан и второго запроса нет; given `401`, then один refresh и одна переигровка с тем же ключом.
- Given `409 WORKSPACE_DELETION_IN_PROGRESS`, then «workspace удаляется», действия погашены, автоматического повтора нет.
- Given `{items}`, when экран открыт, then строки показывают `email`/`status`/`expiresAt`/`createdAt`, неизвестный `status` — `Unsupported`; given `items: []`, then `workspace-invitations-empty`; given `403`, then `workspace-invitations-forbidden`, а не пустой список; повторное открытие снова шлёт `GET`.
- Given строку приглашения, when отзыв, then ровно один `DELETE`; `204` перечитывает список; `403`/`404`/`409` типизированы, `404` перечитывает; второго запроса по строке до завершения первого нет.
- Given ответ `201`/`200`, then в срезе нет поля токена, нет сборки ссылки, нет `mailto:`; `email` не попадает в `console`, в тексты отказов и в имена тестов; никаких обращений вне `API_ORIGIN`.
- Given создание и отзыв, then ни одна локальная строка не изменена (`COUNT(*)` и дайджест по всем пользовательским таблицам), `wipe`/`applyAccessRevoked` не вызваны, схема v7.
- Given полный прогон, then `tsc`/`oxlint`/`steiger`/`vitest run`/`npm run ci` — код 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` — без diff.

## Implementation Notes

Решения, принятые на планировании (не видны пользователю как выбор, поэтому не вынесены в
Open Questions):

1. **`201` и `204` обязательны.** Контракт объявляет у создания ровно `201`, у отзыва — ровно
   `204`; любой другой `2xx` теперь `invalid-response`, а не «создано»/«отозвано». Это строже
   буквы AC, но честнее: объявить строку отозванной по ответу, которого операция не описывает,
   значило бы выдумать успех.
2. **Форма живёт по `listRead`, а не по фазе `ready`.** `items: []` — успешное чтение, и владелец
   с пустым списком обязан иметь возможность пригласить. Фаза `empty` выключает строки, но не
   форму.
3. **Роль подтверждает сервер, а не клиент.** Читать список может только `OWNER`, поэтому форма
   создания показывается после успешного `GET`; `MEMBER` видит `403` отдельным состоянием, а не
   спрятанную секцию (AD-11).
4. **`Idempotency-Key` — часть намерения**, а не попытки: `intent` живёт, пока email в поле;
   правка адреса начинает новое намерение, успех закрывает старое (AD-48).
5. **Отзыв предлагается только для `PENDING`.** У принятого, отозванного и истёкшего приглашения
   отзывать нечего, а незнакомый статус не получает прав (AD-38). Серверное «already inactive» при
   этом остаётся успехом — `204`, а не ошибкой (AC6).
6. **Отказ формы объясняется до нажатия.** Кнопка гаснет при невалидном адресе, поэтому причина
   приезжает текстом из модели (`emailIssueText`), а не появляется только после нажатия: иначе
   пользователь видел бы мёртвую кнопку без объяснения.

### Что выяснилось при реализации

7. **`404` на отзыве терял собственный код.** Порядок «показать отказ → перечитать список» стирал
   сообщение: успешное чтение снимает прошлый отказ. Исправлено: сначала перечитывание, затем
   отказ; тест фиксирует `kind: 'not-found'` после перечитывания.
8. **Ложная причина при отзыве неактивного приглашения.** Запрет объяснялся «нет доступа», хотя
   роль здесь ни при чём. Добавлена причина `notPending` («отозвать можно только ожидающее»).
9. **Заголовок отказа врал.** «Не удалось прочитать приглашения» стояло и над отказом отзыва;
   теперь заголовок выбирается по `failureScope` (`read`/`create`/`revoke`).
10. **`deletionInProgress` проверяется в контроллере, а не только в разметке.** После `409` прямой
    вызов `submit` не отправляет запрос: иначе единственной защитой была бы серая кнопка (AC4).
11. **Слово `token` не появляется в файлах модели секции.** Валидатор, ядро и контроллер не
    содержат его вовсе; в `workspaceApi.ts` оно осталось только аксессором сессии (`getAccessToken`,
    E8-S1). Страж-тест это фиксирует — иначе «секрета нет» держалось бы на честном слове.
12. **Запрещённые строки в страж-тестах собраны из частей** (`'mail' + 'to:'`,
    `'notespaces' + '://'`): иначе сам страж положил бы их в дерево исходников и
    `Select-String -Pattern "mailto:"` по `src` перестал бы быть пустым (AC7).
13. **«Девять таблиц» из AC8 — в схеме v7 их восемь** (то же расхождение, что в E8-S2/S3):
    `SESSION_SCOPED_TABLES` перечисляет ровно `notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`,
    `outbox`, `access_revocations`, `schedules`, `occurrences`. Сравнение `COUNT(*)` и дайджеста
    сделано по всем восьми, то есть ни одна локальная таблица не осталась непроверенной; число в
    стори названо, а не подогнано.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана, осталось 0). Промпты и
способ исполнения — `_bmad-output/implementation-artifacts/evidence/E8-S4-review-prompts.md`.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | Кнопка «Пригласить» гасла при невалидном адресе без объяснения: причина показывалась только после нажатия (blind-hunter) | medium | patch | Добавлен `emailIssueText` в модель (считается тем же `invitationEmailIssueText`); тест «explains a broken value before the press, and stays silent on an empty field». |
| 2 | Отзыв неактивного приглашения объяснялся «сервер отказал в доступе», хотя роль ни при чём (edge-case) | medium | patch | Ветка `!row.revocable` использовала `REASONS.forbidden`; добавлена `notPending`; тест «не предлагает отзыв для неактивного приглашения» сверяет текст. |
| 3 | `404` на отзыве не доходил до экрана: `fail → emit → run` стирал код успешным перечитыванием (edge-case) | medium | patch | Порядок заменён на `run → fail → emit`; тест «404 перечитывает список и показывает отказ» проверяет `kind: 'not-found'` после перечитывания. |
| 4 | Форма создания требовала фазы `ready`, а `items: []` даёт `empty` — владелец с пустым списком не смог бы пригласить (edge-case) | medium | patch | В состояние добавлен `listRead` (успешное чтение, включая пустое); тесты модели и секции. |
| 5 | `deletionInProgress` гасил только разметку: прямой вызов `submit` всё равно отправил бы запрос и получил тот же `409` (edge-case) | medium | patch | Проверка добавлена в контроллер; тест «409 … гасит действия» проверяет, что `POST` не ушёл. |
| 6 | Заголовок отказа был всегда «Не удалось прочитать приглашения», в том числе над отказом отзыва (blind-hunter) | low | patch | `errorTitle` выбирается по `failureScope`; тест «отказ отзыва называет свой заголовок». |
| 7 | Код `403` печатался дважды: в fallback-тексте `invitationsForbidden` и отдельной строкой `Код:` (blind-hunter) | low | patch | Код убран из текста (тот же приём, что в E8-S3); страница печатает код отдельной строкой. |
| 8 | «`IDEMPOTENCY_KEY_REUSED` надо повторить с новым ключом» (blind-hunter) | false | — | Новый ключ — уже другая операция: `intent` не перегенерируется на повтор, ключ меняется только при смене адреса или после успеха. Тесты «повтор … тот же ключ и то же тело» и «409 IDEMPOTENCY_KEY_REUSED … второго запроса нет» это фиксируют. |
| 9 | «Токен приглашения можно достать из `id` (ULID)» (blind-hunter) | false | — | `id` — идентификатор строки, а не секрет; контракт не возвращает токен, страж `invitationsBoundary` запрещает слово `token` в файлах модели и проверяет отсутствие ссылки/почты. |
| 10 | «Секцию у `MEMBER` надо скрыть, а не показывать `403`» (blind-hunter) | false | — | AD-11 и AC5 требуют обратного: «скрытая по роли кнопка» и «сервер отказал» — разные состояния. Скрытие по клиентской роли было бы догадкой о правах. Тест «403 — состояние, а не пустота» фиксирует. |
| 11 | «`GET …/invitations` может вернуть `nextCursor`, который клиент потеряет» (verification-gap) | false | — | У операции нет ни `limit`, ни `cursor`, ни `nextCursor` (`openapi.yaml:402–413`); «страница» — весь список, второй запрос контрактом не предусмотрен. |
| 12 | «`createdAt`/`expiresAt` надо форматировать по-человечески» (blind-hunter) | low | reject | Косметика ценой второго источника правды о дате: клиент не пересчитывает даты сервера (AD-14/AD-40), а время жизни окна принадлежит серверу. |
| 13 | Проводка секции («монтирование → `open()` → `GET`», «нажатие → `POST`/`DELETE`») не покрыта поведенческим тестом (verification-gap) | medium (unverified) | defer | Рендерера в стеке нет; контроллер и страж покрывают части. Запись добавлена в `deferred-work.md`. |
| 14 | `deletionInProgress` не снимается до перемонтирования секции (edge-case) | low | defer | Снять его может только серверное подтверждение, которого в контракте нет (`GET /workspaces/{id}` читает экран настроек, а не секция). Запись добавлена в `deferred-work.md`. |

Сводка: `patch` — 7 находок (все внесены, затронутые тесты зелёные), `defer` — 2 (записаны в
`deferred-work.md`), `false` — 4, `low/reject` — 1. Loopback не потребовался: `intent_gap` и
`bad_spec` пусты.

## Design Notes

Почему секция — отдельный компонент страницы: хук нельзя вызывать условно, а у `PERSONAL` и вне
`READY` запроса `GET …/invitations` быть не должно; видимость решает `workspaceSettingsScreenState`
(`invitations.visible`), и только при `true` монтируется подкомпонент с хуком. «Нет запроса»
следует из архитектуры, а не из флага внутри хука.

Почему форма создания появляется только в фазе `ready`: читать приглашения может только `OWNER`,
поэтому успешный `GET` — это и есть серверное подтверждение роли. Клиент не переспрашивает роль у
себя: `MEMBER` получает `403`, и это отдельное состояние (`workspace-invitations-forbidden`), а не
скрытая кнопка (AD-11).

Почему ключ идемпотентности принадлежит намерению: `intent` живёт ровно столько, сколько email в
поле; правка email создаёт новое намерение, успех закрывает старое. Повтор после сетевого отказа
уходит с тем же ключом и тем же телом — иначе сервер увидел бы другую операцию и
`IDEMPOTENCY_KEY_REUSED` потерял бы смысл (AD-48).

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода
- `npx oxlint` — 0 предупреждений, 0 ошибок (526 файлов, 97 правил)
- `npx steiger ./src` — «No problems found!»
- `npx vitest run src/entities/workspace` — 14 файлов / 243 теста, код 0
- `npx vitest run src/pages/workspace-settings` — 3 файла / 60 тестов, код 0
- `npx vitest run src/shared/api` — 8 файлов / 235 тестов, код 0
- `npx vitest run src/test/contract/workspaceLifecycleFixtures.test.ts` — 1 файл / 12 тестов, код 0
- `npx vitest run src/test/__tests__/invitationsBoundary.test.ts` — 1 файл / 18 тестов, код 0
- `npx vitest run` — 206 файлов / 2697 тестов, код 0
- `npm run ci` — код 0 (206 файлов / 2697 тестов)
- `Select-String -Path src\shared\api\endpoints.ts -Pattern "invitations|invitation\("` — два пути
- `Select-String -Path src\shared\api\client.ts -Pattern "Idempotency-Key" -Context 0,3` — ключ у создания, нет у отзыва
- `Select-String -Path src\entities\workspace\model\useWorkspaceInvitations.ts -Pattern "idempotencyKey|revoke"` — 19 совпадений (намерение, отзыв, `pendingInvitationId`)
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "notespaces://"` — пусто
- `Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "mailto:"` — пусто
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "token|notespaces://"` — не пусто **только** проводкой сессии E8-S1/S3 (`getAccessToken`/`accessToken`) и двумя строками теста, поднимающего клиент; секрета приглашения нет (разбор — в `evidence/E8-S4-invitations-gates.txt`, п. 4)
- `Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\."` — пусто
- `Get-ChildItem src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"` — пусто
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто

**Результат (см. `evidence/E8-S4-invitations-gates.txt`):** `tsc` — 0, `oxlint` — 0 ошибок на 526
файлах, `steiger` — «No problems found», `vitest run` — 206 файлов / 2697 тестов, `npm run ci` — 0.
Один промежуточный полный прогон внутри `npm run ci` дал два таймаута в
`schedulesRepository.test.ts` и `occurrencesRepository.test.ts` (не файлы этой стори, настоящая
SQLite под параллельной нагрузкой); изолированно — 43/43, следующий прогон — 206/206 и 2697/2697,
число в evidence воспроизведено.
