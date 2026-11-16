---
story: E8-S5
epic: E8
title: "Приём приглашения: deep link notespaces://invite и вставка токена, без утечки секрета"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S4]
ad: [AD-13, AD-36, AD-38, AD-39, AD-48, AD-50, AD-51]
requirements: [FR1, FR5, FR8, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR5, AR6, AR7, AR8, AR9, AR10, AR11, AR12]
---

# E8-S5 — Приём приглашения: deep link и вставка токена

## Цель

Завершить сценарий приглашения со стороны приглашённого: открыть `notespaces://invite?token=…` (схема
`notespaces` уже объявлена в `app.json`, `expo-linking 58.0.16` уже в стеке) или вставить токен вручную, затем
отправить `POST /invitations/accept` с телом `{token}` и показать `Workspace`, в который пригласили
(`200`). Токен — секрет: он не логируется, не сохраняется, не уходит в query HTTP-запроса и стирается из
состояния экрана. Ошибки типизированы: `403` (чужой email / email не подтверждён), `409` (workspace
удаляется или приглашение уже использовано), `410` (срок истёк или приглашение уже потреблено),
неверная форма токена — отказ до запроса.

Сегодня этого нет вовсе: `POST /invitations/accept` не вызывается (`ApiClient`,
`src/shared/api/client.ts:188–299`, не содержит метода), путь не собран
(`src/shared/api/endpoints.ts:56–61`), `Linking` не используется ни в `app/`, ни в `src/` — единственное
упоминание во всём дереве это страж `src/test/__tests__/scheduleBoundary.test.ts:330`, который проверяет,
что маршрут расписания его **не** содержит; маршрута `app/invite.tsx` нет (`app/_layout.tsx:129–148`), а
`expo-linking` числится в `package.json` как транзитивная зависимость шаблона и ни разу не импортируется.

Три правила фиксируются здесь:

1. **Токен не живёт дольше намерения.** Он приходит из ссылки или из поля, попадает в состояние экрана,
   уходит телом запроса и стирается; ни SQLite, ни SecureStore, ни модульная переменная, ни лог (AD-39).
2. **Ссылку разбирает чистый код, а нативный адаптер — тонкий.** Чистая функция принимает уже разобранные
   `{path, queryParams}`; `Linking.parse` вызывается ровно в одном файле маршрута, поэтому логика
   проверяется тестами без React Native.
3. **Клиент не создаёт аккаунт и не подменяет email (AD-13).** Приём возможен только в сессии; если
   пользователь не вошёл — работает существующий gate `app/_layout.tsx`, а не «приглашение создаст
   пользователя». Сервер решает, совпадает ли email приглашения с подтверждённым email вызывающего.

## User story

Как приглашённый, я хочу открыть ссылку из письма или вставить её код в приложение и оказаться в общей
рабочей области, — и хочу видеть внятную причину, если приглашение просрочено, выдано на другой адрес или
уже использовано, а не «что-то пошло не так» и не повторять запрос вслепую.

## Acceptance Criteria

**AC1 — Разбор ссылки: только `invite` и только валидный токен.**
**Given** объект `{ path: 'invite', queryParams: { token: '<32…512 символов>' } }`,
**When** он разбирается,
**Then** возвращается токен как есть — без обрезки, нормализации и декодирования «на глаз»,
**And** **Given** путь `invite/`, `invitations/accept`, `note/123`, пустой путь или отсутствующий `path`,
**Then** типизированный отказ `INVITATION_LINK_UNKNOWN_PATH`,
**And** **Given** `token` отсутствует, пришёл массивом, пустой, короче 32 или длиннее 512,
**Then** типизированные отказы (`INVITATION_LINK_NO_TOKEN`, `INVITATION_LINK_INVALID_TOKEN`) — по отдельности,
а не один «неверная ссылка»,
**And** **Given** `token` — массив (`?token=a&token=b`), **Then** значение не «первое из», а отказ: два токена в
одной ссылке не дают выбрать один молча.

**AC2 — Вставка токена и явное подтверждение.**
**Given** экран приёма открыт,
**When** пользователь вставляет токен в поле `invitation-token-input`,
**Then** форма проверяет ровно форму (32…512) и разрешает отправку только при валидной форме,
**And** запрос **не** отправляется автоматически ни при открытии экрана, ни при вставке — только после
`invitation-accept-submit`,
**And** **Given** невалидная форма, **Then** `invitation-invalid-token` без запроса к серверу,
**And** **Given** токен пришёл из ссылки, **Then** он попадает в то же поле (пользователь видит, что
принимает) и всё равно требует подтверждения.

**AC3 — Запрос: тело, заголовки, отсутствие ключа идемпотентности.**
**Given** валидный токен,
**When** пользователь подтверждает,
**Then** уходит ровно один `POST /invitations/accept` с `Content-Type: application/json` и телом **ровно**
`{ "token": "<токен>" }`,
**And** токен **не** попадает в URL, в query, в заголовки, в `Idempotency-Key` и в имя файла: контракт для
этой операции ключа не объявляет (`openapi.yaml:475–502`), а идентичность операции — сам токен,
**And** приём идемпотентен по контракту («Membership created or returned idempotently»), поэтому повторный
`200` не создаёт второго эффекта,
**And** `200` разбирается как `Workspace` и показывается состояние `invitation-accepted` с `name` и `role`,
плюс действие «Открыть список workspace» (переход на экран из E8-S1) — активный workspace эта стори **не**
переключает (это E8-S6).

**AC4 — Отказы типизированы и не повторяются.**
**Given** ответ `403 FORBIDDEN`,
**Then** состояние `invitation-forbidden`: «приглашение выдано на другой email или email не подтверждён»,
**And** **Given** `409 CONFLICT` (в том числе `WORKSPACE_DELETION_IN_PROGRESS`), **Then** состояние
`invitation-conflict`: «workspace удаляется или приглашение уже использовано»,
**And** **Given** `410 GONE`, **Then** состояние `invitation-expired`: «срок приглашения истёк»,
**And** ни один из этих ответов не ретраится автоматически (`shouldRetry`,
`src/shared/api/retry.ts:28–29`, ретраит только `GET`) и не превращается в «повторим ещё раз»,
**And** **Given** `401`, **Then** один single-flight refresh и ровно одна переигровка с тем же телом.

**AC5 — Токен не утекает.**
**Given** токен в состоянии экрана,
**When** запрос завершился успехом, отказом или экран закрыт,
**Then** токен стёрт из состояния; он не записан ни в SQLite, ни в SecureStore, ни в модульную переменную,
ни в `globalThis`,
**And** **Given** запрос упал, **Then** ни `ApiError.message`, ни `detail`, ни лог не содержат токена: тест
подставляет маркерное значение и проверяет, что оно не встречается ни в одном собранном сообщении и ни в
одной записи перехваченного `console`,
**And** `Select-String` по срезу не находит `console.` вовсе, а `Linking` встречается ровно в одном файле —
`app/invite.tsx` (чистый разбор отделён от нативного адаптера),
**And** в отчёте и evidence нет ни токена, ни его префикса.

**AC6 — Сессия, аккаунт, email (AD-13).**
**Given** пользователь не вошёл,
**When** открыта ссылка,
**Then** приём невозможен: работает существующий gate (`app/_layout.tsx`), клиент не создаёт аккаунт и не
просит пароль,
**And** клиент не отправляет `email` вместе с токеном и не подставляет email из сессии в тело: единственное
поле — `token`,
**And** **Given** приглашение выдано на незарегистрированный email, **Then** это решение сервера: клиент
показывает `403`/`410` как есть, а не пытается «зарегистрировать» адрес.

**AC7 — Схема и данные не тронуты.**
**Given** приём приглашения,
**When** он завершился,
**Then** ни одна таблица SQLite не изменилась и не появилась (`LATEST_SCHEMA_VERSION` = 7, миграций нет,
`SESSION_SCOPED_TABLES` не меняется), `wipe` и `applyAccessRevoked` не вызваны (сравнение `COUNT(*)` до/после
по девяти таблицам),
**And** ответ `Workspace` используется только для показа; кеша нет (AD-51).

**AC8 — Разметка, словарь `testID`, слои.**
**Given** экран приёма,
**Then** разметка содержит `invitation-accept-screen`, `invitation-token-input`, `invitation-accept-submit`,
`invitation-accepted`, `invitation-invalid-token`, `invitation-forbidden`, `invitation-conflict`,
`invitation-expired`, `invitation-accept-error`,
**And** решения принимает чистая функция `invitationAcceptScreenState`, а не JSX,
**And** `pages/invitation-accept` не импортирует `shared/lib`; `heroui-native`, `StyleSheet.create` и hex в
срезе не появляются; маршрут `app/invite.tsx` — тонкая обёртка (как `app/note/[noteId]/schedule.tsx`).

**AC9 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых
зависимостей нет (`expo-linking` уже стоит и не обновляется),
**And** `app.json` (`scheme: "notespaces"`) не меняется: ссылка работает на существующей схеме.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts:188–299` — нет `acceptInvitation`; `POST` без тела клиент использовать умеет, но
  операции нет.
- `src/shared/api/endpoints.ts:56–61` — нет пути `/invitations/accept`; пути собираются только здесь.
- `src/shared/api/types.ts` — нет типа входа приёма; `Workspace` уже есть.
- `app/_layout.tsx:129–148` — маршрута `invite` нет; `Stack.Protected` перечисляет `index`,
  `note/[noteId]`, `note/[noteId]/schedule`, `dev-seed`, `dev-content`, `sign-in`.
- Весь `src` и `app`: `Linking` не встречается ни разу (проверено `Select-String`); `expo-linking` не
  импортируется, хотя лежит в `package.json`.
- `app.json` — `"scheme": "notespaces"` (схема есть, обработчика нет).
- `src/pages/notes-list/ui/NotesListPage.tsx`, `src/pages/workspaces/*` — места для действия «принять» нет.
- `openapi.yaml:475–502` — `POST /invitations/accept`: тело `{token}` (32…512), `200` → `Workspace`, `403`,
  `409`, `410`; параметра `Idempotency-Key` нет.
- `contracts/fixtures.yaml:103` — `acceptInvitation: WORKSPACE_DELETION_IN_PROGRESS` во время `DELETING`.

**Новые и изменяемые файлы:**

- `src/shared/api/endpoints.ts` — `invitationPaths.accept = '/invitations/accept'`.
- `src/shared/api/client.ts` — `acceptInvitation({ token })`: тело `{token}`, разбор `200` как `Workspace`,
  отказ старого поколения по `getEpoch`.
- `src/shared/api/types.ts` — `AcceptInvitationInput`.
- `src/shared/api/index.ts` — ре-экспорт.
- `src/entities/workspace/model/invitationLink.ts` — новый: чистый разбор `{ path, queryParams }` →
  `{ kind: 'token', token } | { kind: 'invalid', code }`; коды `INVITATION_LINK_*`.
- `src/entities/workspace/model/invitationAcceptState.ts` — новый: чистое ядро приёма
  (`idle | submitting | accepted | invalid-token | forbidden | conflict | expired | error`).
- `src/entities/workspace/model/useAcceptInvitation.ts` — новый хук: форма, отправка, типизированные
  состояния, стирание токена после завершения.
- `src/entities/workspace/index.ts` — публичный API среза.
- `src/pages/invitation-accept/index.ts`, `model/invitationAcceptScreenState.ts`,
  `ui/InvitationAcceptPage.tsx` — новый экран.
- `app/invite.tsx` — маршрут и единственное место с `Linking.parse`; `app/_layout.tsx` — регистрация в
  `Stack.Protected`.
- `steiger.config.ts` — точечное исключение на `src/pages/invitation-accept/**`, если правило попросит.
- Тесты: `src/entities/workspace/model/__tests__/invitationLink.test.ts`,
  `invitationAcceptState.test.ts`, `useAcceptInvitation.test.ts`,
  `src/pages/invitation-accept/model/__tests__/invitationAcceptScreenState.test.ts`,
  `src/shared/api/__tests__/client.test.ts` (раздел accept),
  `src/test/__tests__/invitationBoundary.test.ts`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/workspace
npx vitest run src/pages/invitation-accept
npx vitest run src/shared/api
npx vitest run
npm run ci
```

Ссылка, путь и единственный адаптер (AC1, AC8):

```text
Get-ChildItem app,src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "Linking"
Select-String -Path app\invite.tsx -Pattern "Linking|invite"
Select-String -Path src\entities\workspace\model\invitationLink.ts -Pattern "INVITATION_LINK|32|512"
```

Первая команда обязана найти ровно один продуктовый файл — `app/invite.tsx` (прочие совпадения — тесты-
стражи, которые проверяют отсутствие `Linking` в других маршрутах).

Токен не утёк (AC5):

```text
Get-ChildItem src\entities\workspace,src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\."
Get-ChildItem src\entities\workspace,src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "SecureStore|AsyncStorage|expo-sqlite|token\s*:.*localStorage"
Select-String -Path src\shared\api\client.ts -Pattern "acceptInvitation" -Context 0,20
```

Первые две обязаны быть пустыми. Третья — показывать, что токен уходит только телом.

Тело и отсутствие ключа (AC3):

```text
Select-String -Path src\shared\api\endpoints.ts -Pattern "invitationPaths|invitations/accept"
Select-String -Path src\entities\workspace\model\useAcceptInvitation.ts -Pattern "Idempotency-Key"
```

Вторая обязана быть пустой: у операции приёма ключа идемпотентности нет.

Схема и данные не тронуты (AC7):

```text
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
Select-String -Path src\shared\lib\session\wipe.ts -Pattern "SESSION_SCOPED_TABLES" -Context 0,10
Get-ChildItem src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json app.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json app.json
```

## Вне объёма

Создание/список/отзыв приглашений — E8-S4. Переключение активного workspace после приёма — E8-S6 (эта стори
только показывает `Workspace` и предлагает перейти в список). Отправка писем и magic link — AD-13: клиент их
не делает; токен приходит снаружи. Создание аккаунта, вход по приглашению и смена email — не делаются
(AD-13). Прогрев/универсальные ссылки (Associated Domains, App Links) не настраиваются: используется уже
объявленная схема `notespaces`, нативная приёмка deep link — вне объёма (Приложение B, п. 8 нарезки).
Таблиц, колонок, миграций нет (схема v7). Правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`, `app.json`. Новые зависимости. Чистка локальных данных — только барьер AD-32 (E6-S5).

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`); вариант B (durable
delete set, контракт 1.2.0); checklist-редактор (R6); awareness; поиск/вложения/E2EE/web; приёмка на
устройстве и проверка deep link на устройстве; уборка Q16-хвоста; расхождение стенда (Node 22.23.4 против
24.x спины); запоминание активного workspace между рестартами (вне объёма эпика).

## Ссылки на AD

- **AD-13** — парольная идентичность: только email/password, никаких писем и magic link; здесь — клиент не
  отправляет почту, не собирает ссылку, не создаёт аккаунт и не меняет email; единственное поле запроса —
  `token`.
- **AD-39** — наблюдаемость без секретов: токен приглашения не логируется, не попадает в сообщения об
  ошибках и в evidence.
- **AD-38** — ошибки типизированы: `403`, `409`, `410` и коды формы ссылки — отдельные состояния, а не одно
  «не получилось».
- **AD-36** — сессия и epoch: ответ старого поколения не применяется; `401` — один single-flight refresh и
  одна переигровка с тем же телом.
- **AD-48** — онлайн-путь: `POST /invitations/accept` не ставится в outbox, не выполняется в `DEGRADED`, не
  ретраится автоматически; ключа идемпотентности контракт не объявляет, и клиент его не выдумывает.
- **AD-50** — слои: чистый разбор и модель — в `entities/workspace`, экран — в `pages/invitation-accept`,
  нативный адаптер — в `app/invite.tsx`; `local/pages-no-shared-lib` не ослаблен.
- **AD-51** — никакого кеша: ответ `200` используется для показа и не сохраняется.
- **AD-45** (среда) — `scheme` берётся из `app.json` сборки; переключателя сред в рантайме не появляется.

## Задачи (чеклист)

- [x] `invitationPaths.accept`; второй литерал `/invitations/accept` не появляется.
- [x] `acceptInvitation`: тело **ровно** `{token}`, без ключа идемпотентности, разбор `200` как `Workspace`,
      отказ старого поколения по `getEpoch`.
- [x] `invitationLink`: чистый разбор `{path, queryParams}`; коды `INVITATION_LINK_UNKNOWN_PATH`,
      `INVITATION_LINK_NO_TOKEN`, `INVITATION_LINK_INVALID_TOKEN`; массив токенов — отказ.
- [x] `invitationAcceptState` + `useAcceptInvitation`: `idle | submitting | accepted | invalid-token |
      forbidden | conflict | expired | error`; токен стирается после завершения.
- [x] Экран `pages/invitation-accept` + маршрут `app/invite.tsx` (`Linking.parse` только здесь) +
      регистрация в `_layout.tsx`; `testID` по словарю AC8.
- [x] Тесты: 6 форм ссылки и 3 отказа, форма токена 32…512, тело запроса, отсутствие ключа, `200` → `Workspace`,
      `403`/`409`/`410` отдельными состояниями, отсутствие авторетрая, один refresh на `401`, токен не в
      сообщениях и не в `console`, count девяти таблиц до/после.
- [x] Статический страж `invitationBoundary`: `Linking` только в `app/invite.tsx`, `testID` словарь,
      отсутствие `console.`, `shared/lib`, `heroui-native`, `StyleSheet.create`, hex.
- [x] Гейты 0; границы без diff (включая `app.json`). Коммит `feat(E8-S5): …` делает разработчик стори.

## Отчёт по сборке

**Что сделано.** Приём приглашения стал возможен: чистый разбор ссылки (`parseInvitationLink`,
`invitationLinkNotice`), прямое `POST /invitations/accept` с телом ровно `{token}` и без ключа
идемпотентности, типизированные состояния экрана, маршрут `app/invite.tsx` как единственное место с
нативным разбором URL и экран `pages/invitation-accept` со словарём `testID` AC8.

Файлы: `src/shared/api/{endpoints,types,client,index}.ts`; `src/entities/workspace/model/{invitationLink,
invitationAcceptState,useAcceptInvitation,workspaceApi}.ts` и `src/entities/workspace/index.ts`;
`src/pages/invitation-accept/{index,model/invitationAcceptScreenState,ui/InvitationAcceptPage}.ts(x)`;
`app/invite.tsx` и регистрация маршрута в `app/_layout.tsx`. Тесты: `invitationLink.test.ts` (33),
`invitationAcceptState.test.ts` (25), `useAcceptInvitation.test.ts` (19),
`invitationAcceptScreenState.test.ts` (25), раздел accept в `client.test.ts` (+15),
`invitationBoundary.test.ts` (20). Схема, `SESSION_SCOPED_TABLES`, `contracts/`, спина, `transport.ts`,
`src/protocol/`, `package.json`, `app.json` — без изменений; новых зависимостей нет; `steiger.config.ts`
не понадобился (исключений не потребовалось).

**Переписанные старые ожидания — одно, с причиной.** `src/test/__tests__/invitationsBoundary.test.ts:313`:
блок отзыва в клиенте ограничивался следующим методом `createRealtimeTicket`; E8-S5 вставила между
отзывом и тикетом `acceptInvitation`, поэтому окно кончается на нём. Требование «у отзыва ни ключа,
ни тела, ни email» не изменилось — без правки чужой `body:` попадал в проверку.

**Числа гейтов (2026-11-16, Node v22.23.4, baseline `5e46024e`).** `npx tsc --noEmit` — 0, без вывода;
`npx oxlint` — 0 предупреждений и 0 ошибок (538 файлов, 97 правил); `npx steiger ./src` — «No problems
found»; `npx vitest run src/entities/workspace` — 17/320; `src/pages/invitation-accept` — 1/25;
`src/shared/api` — 8/250; `src/test/__tests__/invitationBoundary.test.ts` — 1/20; `npx vitest run` —
211 файлов / 2834 теста (было 206 / 2697); `npm run ci` — код 0. Замечание о стенде: цепочка
`npm run ci` из четырёх прогонов трижды дала таймаут 5000 мс в `schedulesRepository.test.ts` и
`occurrencesRepository.test.ts` (файлы E7, изолированно 43/43 за 4,0 с, изменённых файлов не
касаются); четвёртый прогон — 211/211 и 2834/2834. Причина найдена и устранена — см. абзац
«Стабилизация двух тестов E7» в конце отчёта. Evidence — `evidence/E8-S5-invitation-accept-gates.txt`,
промпты саморевью — `evidence/E8-S5-review-prompts.md`.

**Отклонения и названные следствия.**
1. **Deep link и спина.** Спина держит deep links в `Deferred` («после v1»). Нарезка E8 (Приложение B,
   п. 8) сужает задачу до чистого разбора и тонкого адаптера на **уже объявленной** схеме `notespaces`:
   универсальные ссылки (Associated Domains, App Links) не настраиваются, нативная приёмка на
   устройстве не проверяется. Противоречия с контрактом нет: `POST /invitations/accept` — операция
   1.1.0, а схема приложения этой стори не меняется.
2. **«Девять таблиц» — в схеме v7 их восемь** (то же, что в E8-S2/S3/S4). Страж сравнивает `COUNT(*)` и
   дайджест по всем восьми: ни одна локальная таблица не осталась непроверенной.
3. **Сетевой отказ тоже стирает токен** (AC5 называет отказ концом жизни токена). Следствие названо:
   после сетевого отказа токен вводится заново, автоматического повтора нет (AD-48).
4. **`403 EMAIL_NOT_VERIFIED`** — второй объявленный код того же ответа, поэтому состояние одно
   (`invitation-forbidden`), а код показывается как есть.
5. **`Linking.parse` схлопывает повторный `token`** (`?token=a&token=b` → последнее значение). Чистая
   функция массив отвергает и это доказано; нативный адаптер дубль различить не может — записано в
   `deferred-work.md`, а не спрятано.
6. **Один `testID` сверх словаря AC8** — `invitation-accepted-open-workspaces` у действия «Открыть
   список областей»; в обязательный минимум AC8 он не добавлен, словарь AC8 не расширен.

**Что осталось вне доказательств.** Маршрут и проводка («ссылка → поле → контроллер») не исполняются
тестами: рендерера в стеке нет, `expo-linking` в тестах не поднимается, приёмка на устройстве — вне
объёма (Приложение B, п. 8). Записано в `deferred-work.md` вместе с дублем параметра и навигацией по
ссылке, пришедшей вне маршрута.

**Стабилизация двух тестов E7 (внесена в тот же коммит E8-S5).** Красный `npm run ci` после E8-S5
давали не изменения стори, а два старых тяжёлых теста E7-S2 (AC3, AC7): «deletes more note ids than
one parameter chunk allows in a single call» в `schedulesRepository.test.ts` и
`occurrencesRepository.test.ts`. Каждый засевал 401 строку 401 отдельным автокоммит-INSERT в
настоящую SQLite (временный файл с WAL): в изоляции оба файла проходили 43/43 примерно за 2 с, но
под полным параллельным прогоном 211 файлов засев выходил за дефолтные 5000 мс. Выбран вариант A:
засев идёт одной эксклюзивной транзакцией `database.driver.withExclusiveTransaction`; число id
(401), проверка (`removed === 401` и `COUNT(*) = 0`) и продуктовый код не тронуты, таймаут не
поднимался, тест не пропускается. После правки: точечный прогон двух файлов — 2 файла / 43 теста
passed (2,0 с); `npm run ci` — код 0 на каждом полном прогоне (непрерывная серия, тестовая фаза
19,8–28,9 с, включая прогон на этом коммите): `tsc --noEmit` — 0 (без вывода), `oxlint` —
0 предупреждений и 0 ошибок, `steiger ./src` — «No problems found», `vitest run` — 211 файлов /
2834 теста passed. `deferred-work.md` не пополнялся: стабилизация —
не долг, а исправленный тест; status стори остаётся `done`.
