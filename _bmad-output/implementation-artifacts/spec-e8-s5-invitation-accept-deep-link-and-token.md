---
title: 'E8-S5 — Приём приглашения: deep link notespaces://invite, вставка токена и стирание секрета'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '5e46024e6775d74f2c964495e34bdd37cf98b2a9'
context:
  - '_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S5-invitation-accept-deep-link-and-token.md'
  - '_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
  - 'contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Сценарий приглашения обрывается на приглашённом: `POST /invitations/accept` не вызывается
нигде, пути `/invitations/accept` в `endpoints.ts` нет, метода в `ApiClient` нет, маршрута
`app/invite.tsx` нет, а `expo-linking` (58.0.16, уже в стеке) не импортируется ни разу. Ссылка
`notespaces://invite?token=…` со схемой `notespaces` из `app.json` не открывает ничего, вставить токен
руками тоже некуда. Приглашённый не может принять приглашение вообще.

**Approach:** Прямой онлайн-`POST /invitations/accept` по контракту 1.1.0: тело **ровно** `{token}`,
`Idempotency-Key` не передаётся (операция его не объявляет), `200` разбирается как `Workspace` и только
показывается. Ссылку разбирает чистая функция `parseInvitationLink({path, queryParams})` с тремя
отдельными кодами, `Linking.parse` вызывается ровно в одном файле — `app/invite.tsx`. Решения экрана
принимает `invitationAcceptScreenState`, разметка читает словарь `testID`. Токен живёт в React-состоянии
экрана, уходит телом и стирается по завершении намерения; в SQLite, SecureStore, модуль и логи не
попадает.

## Boundaries & Constraints

**Always:** онлайн-только (AD-48): ни строки `outbox`, ни очереди, ни работы в `DEGRADED`, ни
авторетрая — повтор POST делает пользователь, и тело у него то же (`{token}`); `403`/`409`/`410` —
три разных состояния, не одно «не получилось» (AD-38); неизвестный `code`/enum — `Unsupported`, не
маппинг; ответ старого поколения отбрасывается по `getEpoch` **до разбора** (AD-36), `401` — один
single-flight refresh и одна переигровка того же тела; токен не логируется и не попадает в
`ApiError.message`/`detail`/`raw` (AD-39); `PERSONAL` не участвует вовсе (AD-10), роли не решаются на
клиенте (AD-11); схема v7, `SESSION_SCOPED_TABLES` не меняется, `wipe`/`applyAccessRevoked` не
вызываются (AD-25, AD-32); слои AD-50: модель — `entities/workspace`, экран —
`pages/invitation-accept`, нативный адаптер — `app/invite.tsx`, и `pages` не импортирует `shared/lib`.

**Never:** новых таблиц, колонок и миграций; записи приглашения или его токена в SQLite, SecureStore,
модульную переменную, `globalThis`; отправки почты, magic link, сбора ссылки и кнопки «скопировать
ссылку» (контракт не возвращает токен владельцу — AD-13); создания аккаунта, входа по приглашению и
смены email; универсальных ссылок (Associated Domains / App Links) и нативной приёмки deep link;
правок `contracts/`, спины, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `app.json`;
новых зависимостей (`expo-linking` не обновляется); переключения активного workspace (это E8-S6);
`Idempotency-Key` у приёма; токена в URL, query, заголовках и имени файла.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| LINK-OK | `{path:'invite', queryParams:{token:<32…512>}}` | `{kind:'token', token}` — значение как есть, без trim/нормализации | — |
| LINK-BAD-PATH | `invite/`, `invitations/accept`, `note/123`, `''`, `path` отсутствует, `path` массивом | `INVITATION_LINK_UNKNOWN_PATH` | запрос не отправляется |
| LINK-NO-TOKEN | `queryParams` без `token`/`queryParams` отсутствует | `INVITATION_LINK_NO_TOKEN` | не путать с пустым значением |
| LINK-TOKEN-BAD | `token: ''`, массив (`?token=a&token=b`), 31, 513 символов, не строка | `INVITATION_LINK_INVALID_TOKEN` («первое из» не берётся) | запрос не отправляется |
| FORM-31/513 | вставка в `invitation-token-input` | `invitation-invalid-token`, кнопка гаснет | коды `empty`/`too-short`/`too-long` |
| PASTE-OK | 32…512 символов | кнопка активна; ничего не отправлено само | отправка только по `invitation-accept-submit` |
| ACCEPT-200 | валидный токен, `200` + `Workspace` | ровно один `POST /invitations/accept`, тело `{"token":…}`, `Content-Type: application/json`, **без** `Idempotency-Key`; состояние `invitation-accepted` с `name` и `role` + действие «Открыть список workspace» | `200` обязателен: другой `2xx` — `invalid-response` |
| ACCEPT-403 | `403 FORBIDDEN` / `EMAIL_NOT_VERIFIED` | `invitation-forbidden`: «другой email или email не подтверждён» | повтора нет; токен стёрт |
| ACCEPT-409 | `409 CONFLICT` / `WORKSPACE_DELETION_IN_PROGRESS` | `invitation-conflict`: «workspace удаляется или приглашение уже использовано» | повтора нет; токен стёрт |
| ACCEPT-410 | `410 GONE` | `invitation-expired`: «срок истёк или приглашение потреблено» | повтора нет; токен стёрт |
| ACCEPT-401 | `401` | один refresh и ровно одна переигровка того же тела | второй refresh нет; `401` после refresh — `error` |
| STALE-EPOCH | смена поколения посреди запроса | `applied:false`: ни `Workspace`, ни отказа | — |
| NO-LINK | экран открыт без ссылки | пустое поле, `idle`, запроса нет | — |
| OFFLINE | сессия не `AUTHENTICATED` | запрос не отправляется, экран говорит «нужно соединение» | локальный запрет не выдаётся за отказ сервера |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `authPaths` (`:40–46`), `projectionPaths` (`:56–125`); путь приёма добавляется новым списком `invitationPaths.accept`, второго литерала `/invitations/accept` не появляется.
- `src/shared/api/types.ts` — алиасы контракта (`:33` `Workspace`); образец результата-ветки — `CreateInvitationResult` (`:339–341`); `AcceptInvitationInput`/`AcceptInvitationResult` кладутся рядом.
- `src/shared/api/client.ts` — `send` (`:1591–1661`: один refresh на `401`, `shouldRetry` только `GET`), `parseWorkspace` (`:732–743`), `isWorkspace` (`:708–722`), `createWorkspaceInvitation` (`:1974–2005`) — образец epoch-сверки до разбора и обязательного статуса; интерфейс `ApiClient` (`:280–541`).
- `src/shared/api/index.ts` — ре-экспорт (`:27–37`, `:82–138`).
- `src/entities/workspace/model/invitationsState.ts` — образец чистого ядра: фазы (`:56–61`), классы отказа (`:77–89`), тексты (`:111–150`), `blockedInvitationsFailure` (`:168–173`), `describeWorkspaceInvitationsFailure` (`:184–238`), `Unsupported`-статус (`:295–302`).
- `src/entities/workspace/model/useWorkspaceInvitations.ts` — образец контроллера: `useSyncExternalStore` (`:462–524`), `inFlight` (`:203–213`), `dispose` (`:423–426`), `online` из `canStartWorkspaceMutation` (`:468`), локальный запрет в контроллере (`:254–289`).
- `src/entities/workspace/model/workspaceApi.ts` — `createWorkspaceApiClient` (`:117–127`), группы операций (`:135–223`); сюда добавляется `createInvitationAcceptOperations` с `getEpoch`.
- `src/entities/workspace/model/useCreateWorkspace.ts` — `canStartWorkspaceMutation` (`:76`), `WORKSPACE_MUTATION_SESSION_STATE` (`:70`).
- `src/entities/workspace/model/workspaceCapabilities.ts` — роль как UX и `Unsupported` (`:112–184`); второй предикат роли не заводится.
- `src/entities/workspace/index.ts` — публичный API среза (`:141–173` — секция приглашений).
- `src/pages/workspaces/model/workspacesScreenState.ts` и `ui/WorkspacesPage.tsx` — образец страницы: словарь `testID` (`:37–141`), `useRouter` (`:27`, `:201`), `sessionAuth`/`useSession` (`:31`, `:53`).
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — образец словаря `testID` страницы и обязательного минимума (`:37–191`).
- `src/shared/ui/index.ts` — единственная дверь к разметке: `Box`, `Button`, `Input`, `Screen`, `Skeleton`, `Text` (AD-52).
- `app/_layout.tsx` — `Stack.Protected` (`:128–157`): маршрут `invite` объявляется рядом с `workspaces`.
- `app/note/[noteId]/schedule.tsx` — образец тонкого маршрута: только страница и разбор параметра.
- `src/test/__tests__/invitationsBoundary.test.ts` — образец статического стража: `sources()`/`walk()`, словарь `testID`, запрет `console.`, `shared/lib`, hex, `COUNT(*)` по `SESSION_SCOPED_TABLES` на `openTestDatabase`.
- `src/shared/api/__tests__/fakeTransport.ts` — `FakeTransport` с записью метода, URL, заголовков и тела.
- `src/test/setup.ts` — `fetch`/`WebSocket` бросают: сеть в тестах невозможна.
- `src/test/__tests__/scheduleBoundary.test.ts:330` — страж «маршрут расписания не содержит `Linking`»: остаётся в силе (файл другой), менять не нужно.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/endpoints.ts` — `invitationPaths.accept = '/invitations/accept'` — путь знает один список (AD-15).
- [x] `src/shared/api/types.ts` — `AcceptInvitationInput` (`token`, `signal`), `AcceptInvitationResult` (`applied:false | applied:true + Workspace`) — та же форма ветки, что у создания приглашения.
- [x] `src/shared/api/client.ts` — `acceptInvitation`: тело ровно `{token}`, без `Idempotency-Key`, epoch до разбора, `200` обязателен, разбор `parseWorkspace`.
- [x] `src/shared/api/index.ts` — ре-экспорт `invitationPaths` и новых типов.
- [x] `src/entities/workspace/model/invitationLink.ts` — `INVITATION_TOKEN_MIN_LENGTH`/`MAX_LENGTH`, `parseInvitationLink`, `invitationTokenIssue`, коды `INVITATION_LINK_*`, тексты.
- [x] `src/entities/workspace/model/invitationAcceptState.ts` — чистое ядро: `idle|submitting|accepted|invalid-token|forbidden|conflict|expired|error`, `describeAcceptInvitationFailure`, тексты, `roleLabel`, `Unsupported`-роль.
- [x] `src/entities/workspace/model/useAcceptInvitation.ts` — контроллер + хук: `setToken`, `submit(online)`, стирание токена по завершении намерения, `dispose`.
- [x] `src/entities/workspace/model/workspaceApi.ts` — `createInvitationAcceptOperations` (клиент с `getEpoch`).
- [x] `src/entities/workspace/index.ts` — публичный API.
- [x] `src/pages/invitation-accept/model/invitationAcceptScreenState.ts` — словарь `testID` AC8, `invitationAcceptInitialToken`, `invitationAcceptScreenState`.
- [x] `src/pages/invitation-accept/ui/InvitationAcceptPage.tsx` + `index.ts` — экран и ре-экспорт.
- [x] `app/invite.tsx` — единственный `Linking.parse`; `app/_layout.tsx` — регистрация в `Stack.Protected`.
- [x] `steiger.config.ts` — точечное исключение на `src/pages/invitation-accept/**`, если правило попросит (с причиной).
- [x] Тесты: `invitationLink.test.ts`, `invitationAcceptState.test.ts`, `useAcceptInvitation.test.ts`, `invitationAcceptScreenState.test.ts`, раздел приёма в `client.test.ts`, `src/test/__tests__/invitationBoundary.test.ts`.

**Acceptance Criteria:**
- Given `{path:'invite', queryParams:{token:…}}`, when разбор, then токен как есть; given `invite/`, `invitations/accept`, `note/123`, пустой/отсутствующий путь, then `INVITATION_LINK_UNKNOWN_PATH`; given отсутствующий/пустой/массив/31/513, then `INVITATION_LINK_NO_TOKEN` или `INVITATION_LINK_INVALID_TOKEN` по отдельности.
- Given экран и вставка токена, when форма, then ровно 32…512 и отправка только по `invitation-accept-submit`; given невалидная форма, then `invitation-invalid-token` без запроса; given токен из ссылки, then он в том же поле и всё равно требует подтверждения.
- Given подтверждение, when запрос, then ровно один `POST /invitations/accept` с телом ровно `{token}`, `Content-Type: application/json`, без `Idempotency-Key`; `200` — `Workspace` и состояние `invitation-accepted` с `name`/`role`; другой `2xx` — `invalid-response`.
- Given `403`/`409`/`410`, then три отдельных состояния с текстами AC4, ни одно не ретраится; given `401`, then один refresh и одна переигровка с тем же телом.
- Given токен в состоянии, when успех/отказ/закрытие экрана, then он стёрт; ни `ApiError.message`/`detail`, ни `console`, ни SQLite/SecureStore/модуль его не содержат; `Linking` — ровно в `app/invite.tsx`.
- Given не вошедший пользователь, then приём невозможен по существующему gate, аккаунт не создаётся, email в тело не подставляется.
- Given приём, then ни одна локальная таблица не изменена (`COUNT(*)` и дайджест по всем таблицам `SESSION_SCOPED_TABLES`), схема v7, `wipe`/`applyAccessRevoked` не вызваны.
- Given разметка, then словарь AC8 на месте, решения — в `invitationAcceptScreenState`, `pages/invitation-accept` без `shared/lib`, `heroui-native`, `StyleSheet.create` и hex.
- Given полный прогон, then `tsc`/`oxlint`/`steiger`/`vitest run`/`npm run ci` — код 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `app.json` — без diff.

## Implementation Notes

Решения, принятые на планировании (пользователь их увидит, но они не меняют объявленный результат):

1. **Адаптер склеивает хост и путь.** `Linking.parse` для `notespaces://invite?token=…` возвращает
   `hostname: 'invite'`, `path: null` (проверено по `node_modules/expo-linking/build/createURL.js`), а для
   `notespaces:///invite` — `path: 'invite'`. Поэтому `app/invite.tsx` передаёт
   `path = parsed.path !== null && parsed.path !== '' ? parsed.path : (parsed.hostname ?? '')`:
   оба объявленных вида ссылки дают путь `invite`, а «лишний путь» остаётся лишним.
2. **`Linking.parse` схлопывает повторный `token`.** `URLSearchParams.forEach` перезаписывает ключ,
   поэтому `?token=a&token=b` доезжает как последнее значение; чистая функция массив отвергает (AC1) и
   это проверено тестом, но нативный адаптер различить дубль не может. Названо в отчёте и
   `deferred-work.md`, а не спрятано.
3. **Сетевой отказ тоже стирает токен.** AC5 называет отказ концом жизни токена, а держать его «на
   повтор» в замыкании запрещено прямо. Следствие названо: после сетевого отказа токен вводится
   заново; автоматического повтора нет и по AD-48.
4. **`EMAIL_NOT_VERIFIED` — то же состояние, что `FORBIDDEN`.** Контракт объявляет оба кода на `403`,
   AC4 описывает их одной причиной («другой email или email не подтверждён»); код показывается как есть.
5. **`role` показывается как есть плюс подпись.** Незнакомое значение не превращается в `MEMBER`, а
   называется (`Unsupported`, AD-38).

### Что выяснилось при реализации

6. **Чистый разбор ссылки не мог жить в модели экрана.** Первая версия звала `parseInvitationLink`
   из `pages/invitation-accept/model` — и тест этой модели тянул публичный API среза, а вместе с ним
   React Native через `useActiveWorkspace` (падение разбора Flow в vitest). Перенос разбора в
   `invitationLinkNotice` (`entities/workspace`) и импорт **только типов** в модель экрана решил и
   тест, и слой: страница не решает, что делать с неверной ссылкой.
7. **`Linking.parse` отдаёт хост, а не путь, для ссылки объявленного вида.** Для `notespaces://invite`
   `path` пуст, а `hostname` равен `invite`; для `notespaces:///invite` наоборот. Адаптер берёт
   непустой `path`, иначе `hostname` — и «лишний путь» (`invite/`, `note/123`) остаётся лишним.
8. **Сетевой отказ тоже стирает токен.** AC5 называет отказ концом жизни токена; держать его «на
   повтор» в замыкании запрещено. Следствие названо: после сетевого отказа токен вводится заново.
9. **`dispose` пересобирает снимок.** Первая версия стирала токен в переменной, но `getView()`
   возвращал прежний снимок — то есть после закрытия экрана последнее прочитанное состояние ещё несло
   секрет. Поймано тестом «dispose стирает токен даже если запрос не завершился»; снимок теперь
   пересобирается без уведомления подписчиков.
10. **`EMAIL_NOT_VERIFIED` — второй код того же `403`.** Контракт объявляет оба (`openapi.yaml:1584–1585`),
    AC4 описывает их одной причиной, поэтому состояние одно, а код показывается как есть.
11. **Схема v7 создаёт восемь таблиц, а стори говорит «девять»** (то же расхождение, что в
    E8-S2/S3/S4). Страж сравнивает `COUNT(*)` и дайджест по всем восьми — ни одна локальная таблица не
    осталась непроверенной; число названо, а не подогнано.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана, осталось 0). Промпты и
способ исполнения — `_bmad-output/implementation-artifacts/evidence/E8-S5-review-prompts.md`.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | Локальный запрет (`NEEDS_NETWORK`) показывался красным отказом `invitation-accept-error`, да ещё и второй раз подсказкой о соединении: своё правило выдавало себя за ответ сервера (edge-case) | medium | patch | `error.visible` теперь только для не-`blocked` отказов, а `offlineHint` включается и по коду `NEEDS_NETWORK`; тест «`NEEDS_NETWORK` не показывается красным отказом, а объясняется подсказкой» проверяет, что остальные четыре сообщения скрыты. |
| 2 | Две причины под одним полем: отказ ссылки и причина формы рендерились одновременно под одним `testID` (edge-case) | medium | patch | Добавлено `inlineTokenIssueText` (`null`, когда сообщение ссылки уже видно); тест «причина формы не дублируется, когда рядом стоит отказ ссылки». |
| 3 | Действие «Открыть список областей» в состоянии `accepted` не имело `testID`: единственный выход из состояния нельзя было найти ни тестом, ни стражем (blind-hunter) | medium | patch | `INVITATION_ACCEPT_SCREEN_TEST_IDS.acceptedOpenWorkspaces` + страж и тест «действие в принятом состоянии тоже имеет идентификатор»; в обязательный минимум AC8 не добавлено (словарь AC8 не расширяется). |
| 4 | `role` показывается только подписью, а AC3 говорит «с `name` и `role`» (blind-hunter) | false | — | Подпись — это и есть роль в человекочитаемом виде: `accepted.roleLabel` («Владелец»/«Участник»), а сырое значение лежит в `accepted.role` и показывается как есть у незнакомого значения (тест «незнакомая роль не превращается в `MEMBER`»). Прецедент — секция участников E8-S3. |
| 5 | `Linking.parse` схлопывает повторный `token`: `?token=a&token=b` доезжает последним значением, поэтому отказ «массив» из чистой функции на реальной ссылке не срабатывает (edge-case, verification-gap) | low | defer | Разбор проверен по `node_modules/expo-linking/build/createURL.js` (`URLSearchParams.forEach` перезаписывает ключ). Чистая функция массив отвергает и это доказано тестом; нативный адаптер объявлен «тонким» и вторым разборщиком query не обзаводится (AC8). Следствие записано в `deferred-work.md`. |
| 6 | Маршрут и проводка экрана («ссылка → поле → контроллер») не исполняются ни одним тестом: рендерера нет, `expo-linking` в тестах не поднимается (verification-gap) | medium (unverified) | defer | Проверены чистые части: `invitationLinkNotice` (37 тестов), контроллер (19), экранная модель (25), страж «`Linking` только в `app/invite.tsx`» и «маршрут объявлен в защищённой группе». Исполнение адаптера требует устройства или рендерера — это Приложение B п. 8 нарезки. Запись в `deferred-work.md`. |
| 7 | Запрос приёма нельзя отменить: контроллер не передаёт `AbortSignal`, `dispose` не прерывает полёт (edge-case) | low | reject | Ответ после `dispose` не применяется (тест «dispose стирает токен даже если запрос не завершился»), состояние не держит секрет, а добавление `AbortController` — новая ветка состояния и новые тесты ради окна, которое закрывается размонтированием. Правка сложнее прямого исправления (правило reject для `low`). |
| 8 | Ответ мёртвого поколения стирает токен, но оставляет `idle` без объяснения (edge-case) | low | reject | Смена поколения — это выход/смена аккаунта, и gate `app/_layout.tsx` размонтирует экран; объяснять нечего, а «отказ» от мёртвой сессии был бы выдумкой (AD-36). Тест фиксирует `applied: false` → ни успеха, ни отказа. |
| 9 | Ссылка, пришедшая в приложение, когда маршрут `invite` не смонтирован, экран не откроет: навигация по deep link не проверяется (blind-hunter) | low | defer | Приёмка deep link на устройстве — вне объёма (Приложение B п. 8); маршрут и защищённая группа доказаны статически. Запись в `deferred-work.md`. |
| 10 | `/invitations/accept` встречается в `endpoints.ts` трижды, «один литерал» не держится (verification-gap) | false | — | Два из трёх вхождений — комментарии, объясняющие путь; литерал в кавычках ровно один, и страж считает именно его (`endpoints.split("'/invitations/accept'")`), а `tsc` не даёт появиться второму объявлению. |
| 11 | Успех не перечитывает `GET /workspaces`, поэтому список областей может не содержать принятую область до его открытия (verification-gap) | false | — | Список живёт в React-состоянии экрана `pages/workspaces` и читается заново при монтировании (AD-51, E8-S1); кэша, который нужно было бы обновить, не существует, а «Открыть список областей» монтирует экран заново. |

Сводка: `patch` — 3 находки (все внесены, затронутые тесты зелёные), `defer` — 3 (записаны в
`deferred-work.md`), `false` — 3, `low/reject` — 2. Loopback не потребовался: `intent_gap` и
`bad_spec` пусты.

## Design Notes

Почему разбор ссылки — чистая функция, а не часть маршрута: рендерера в стеке нет, поэтому единственный
доказуемый способ проверить «шесть форм пути и три отказа токена» — функция от `{path, queryParams}`.
Нативный адаптер остаётся тонким ровно настолько, чтобы его можно было прочитать глазами: один вызов
`Linking.parse`, одно склеивание пути и передача результата странице.

Почему экран не переключает активный workspace: приём возвращает `Workspace`, в который пригласили, но
выбор активной области — E8-S6 (переключение там — фильтр чтения, а не потеря состояния). Здесь
показывается `name` и `role` и предлагается перейти в список областей.

Почему `200` строго обязателен: контракт объявляет у приёма ровно `200` (`openapi.yaml:491–495`). Другой
`2xx` не выдаётся за «принято» — иначе клиент объявил бы членство по ответу, которого операция не
описывает (тот же приём, что `201`/`204` в E8-S4).

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода.
- `npx oxlint` — 0 предупреждений, 0 ошибок (538 файлов, 97 правил).
- `npx steiger ./src` — «No problems found» (исключений в `steiger.config.ts` не потребовалось).
- `npx vitest run src/entities/workspace` — 17 файлов / 320 тестов, код 0 (было 14 / 243).
- `npx vitest run src/pages/invitation-accept` — 1 файл / 25 тестов, код 0 (новый срез).
- `npx vitest run src/shared/api` — 8 файлов / 250 тестов, код 0 (было 8 / 235).
- `npx vitest run src/test/__tests__/invitationBoundary.test.ts` — 1 файл / 20 тестов, код 0.
- `npx vitest run` — 211 файлов / 2834 теста, код 0 (было 206 / 2697).
- `npm run ci` — код 0 (211 файлов / 2834 теста); см. замечание о стенде ниже.
- `Get-ChildItem app,src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "Linking"` — продуктовый
  файл ровно один, `app/invite.tsx`; прочие вхождения — тесты-стражи.
- `Select-String -Path src\shared\api\endpoints.ts -Pattern "invitationPaths|invitations/accept"` — один
  литерал (остальное — комментарии).
- `Select-String -Path src\entities\workspace\model\useAcceptInvitation.ts -Pattern "Idempotency-Key"` — пусто.
- `Get-ChildItem src\entities\workspace,src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\.|SecureStore|AsyncStorage|expo-sqlite"` — пусто.
- `Get-ChildItem src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"` — пусто.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json app.json` — пусто.

**Результат (см. `evidence/E8-S5-invitation-accept-gates.txt`):** `tsc` — 0, `oxlint` — 0 ошибок на 538
файлах, `steiger` — «No problems found», `vitest run` — 211 файлов / 2834 теста, `npm run ci` — 0.
Замечание о стенде (то же, что в E8-S3/S4 и § `[E7]`): цепочка `npm run ci` из четырёх прогонов трижды
дала таймаут 5000 мс в `schedulesRepository.test.ts` и `occurrencesRepository.test.ts` — файлах E7,
которые проходят изолированно (2 файла / 43 теста, 4,0 с) и не касаются изменённых файлов. Четвёртый
прогон — 211/211 и 2834/2834, exit=0; `npx vitest run` отдельно зелёный.
