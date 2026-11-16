# Эпик E8 «Workspace, участники и приглашения» — финальный отчёт

Дата: 2026-11-16. Стори E8-S7 (приёмочная). Базовая линия эпика — `e48de55` (коммит E7-S8), нарезка —
`358185f` (`docs(E8)`), последняя стори эпика — E8-S6 (`67decf1`); этот отчёт и коммит E8-S7 закрывают эпик.

Эпик дал workspace, участникам и приглашениям **один честный путь записи** — прямой REST с
`Idempotency-Key` там, где его объявляет контракт 1.1.0, — и при этом не завёл ни одной локальной таблицы,
ни второго кеша, ни второго пути чистки данных. Роль объясняет пользователю, что можно, но авторитет
остаётся у сервера; личная область неприкосновенна; удаление — сага, которую клиент не отменяет;
переключение области — фильтр чтения, а не потеря состояния. Ниже — что доказано, чем, за сколько и что
осталось открытым. Ни email, ни токенов приглашений, ни тел запросов здесь нет (AD-39): только пути, числа,
коды и решения.

## 1. Стори эпика

| Стори | Статус | Коммит | Чем проверено |
| --- | --- | --- | --- |
| E8-S1 — список workspace, создание `SHARED`, роли | done | `be8f475` | `src/entities/workspace/model/__tests__/{workspaceListState,workspaceCapabilities,useWorkspaceList,useCreateWorkspace,projection,projectionTrigger}.test.ts`, `src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts`, `src/test/__tests__/{workspaceBoundary,workspaceOnlineOnly}.test.ts` |
| E8-S2 — переименование, удаление-сага, восстановление | done | `6644cc0` | `.../__tests__/{workspaceSettingsState,useWorkspaceSettings}.test.ts`, `src/test/__tests__/workspaceSettingsBoundary.test.ts`, `src/test/contract/workspaceLifecycleFixtures.test.ts` |
| E8-S3 — участники и роли | done | `9ad349f` | `.../__tests__/{membersState,useWorkspaceMembers}.test.ts`, `src/test/__tests__/membersBoundary.test.ts` |
| E8-S4 — приглашения: создание, список, отзыв | done | `5e46024` | `.../__tests__/{invitationsState,useWorkspaceInvitations,invitationEmail}.test.ts`, `src/test/__tests__/invitationsBoundary.test.ts` |
| E8-S5 — приём приглашения: ссылка и токен | done | `eac6d19` | `.../__tests__/{invitationAcceptState,useAcceptInvitation,invitationLink}.test.ts`, `src/test/__tests__/invitationBoundary.test.ts` |
| E8-S6 — активный workspace и фильтр заметок | done | `67decf1` | `.../__tests__/{activeWorkspaceResolve,activeWorkspaceSelection,activeWorkspaceState}.test.ts`, `src/entities/note/model/__tests__/notesListWorkspaceSwitch.test.ts`, `src/test/__tests__/workspaceSwitchBoundary.test.ts` |
| E8-S7 — сквозной сценарий, § `[E8]`, отчёт | done | коммит `feat(E8-S7)` этой стори | `src/test/epic8/endToEnd.test.ts` (2 теста), `src/test/__tests__/epic8Boundaries.test.ts`, § `[E8]` в `measurements.md` |

Порядок эпика — `S1 → S2 → S3 → S4 → S5`, `S1 → S6`, `{S5, S6} → S7`; обратных зависимостей не появилось.
Четыре среза (`entities/workspace`, `pages/workspaces`, `pages/workspace-settings`,
`pages/invitation-accept`) и один маршрут (`app/invite.tsx`) вошли в существующие слои без новых движков;
`steiger.config.ts` не потребовал исключений.

## 2. Что доказано и чем

1. **Онлайн — один путь записи.** `POST /workspaces`, `PATCH`/`DELETE`/`restore`, приглашения и приём идут
   прямыми REST-вызовами; ни одна строка `outbox` не появляется, `POST /sync/push` с командой workspace не
   отправляется ни разу. Доказано сквозным прогоном (сравнение `COUNT(*)` outbox до/после и ноль запросов
   `/sync/push`), тестами контроллеров и стражами `workspaceBoundary`/`workspaceOnlineOnly`.
2. **`Idempotency-Key` — на намерение, а не на попытку.** Ключ объявлен контрактом только у `POST
   /workspaces`, `POST …/invitations` и `POST …/restore`; у `PATCH`, `DELETE` и `POST /invitations/accept`
   его нет. В прогоне 6 различных ключей на 9 запросах: повтор после обрыва сети ушёл **теми же байтами и
   тем же ключом**, а `409 IDEMPOTENCY_KEY_REUSED` показан кодом и не повторён.
3. **401 — один refresh и одна переигровка.** `POST …/invitations` сначала получил `401`, затем тот же
   запрос ушёл повторно с тем же ключом и телом; счётчик refresh в прогоне — 1 (AD-36).
4. **PERSONAL неприкосновенен, действий у него нет.** `selectPersonalWorkspace` вернул ту же личную область
   и не бросил ни `WORKSPACE_MISSING`, ни `WORKSPACE_AMBIGUOUS`; `canRename`/`canDelete`/`canRestore` для
   личной области ложны по модели, а не по разметке (AD-10). Доказано прогоном и тестами S1/S2.
5. **Удаление — сага, которую клиент не отменяет.** `202` и `DELETING` берутся из тела ответа, `TOMBSTONED`
   — из `GET /workspaces/{id}`, восстановление разрешено только после него. `409 CONFLICT` со второго
   клиента перечитывает состояние и **не** повторяет `PATCH`; `409 WORKSPACE_DELETION_IN_PROGRESS`
   приезжает четыре раза (приглашение, отзыв, приём, восстановление) и каждый раз показывается кодом (AD-11,
   AD-38).
6. **Данные не пострадали.** За время операций над областью все восемь таблиц `SESSION_SCOPED_TABLES`
   совпали по `COUNT(*)` и дайджесту значений, `sync_state` не изменил курсор, `outbox` и
   `access_revocations` остались пустыми, `applyAccessRevoked` не вызван ни разу, `wipeSessionData` — тоже
   (AD-32). Схема осталась **v7**: новых таблиц, колонок и миграций нет.
7. **Переключение области — фильтр, а не сброс.** Выбор активной области не тронул ни курсор, ни очередь, ни
   строки; следующий pull ушёл с тем же `cursor-e8-2`, что был до переключения, и принёс заметку общей
   области, которую фильтр `createWorkspaceNotesList` показал, не тронув личные строки (AD-24, AD-36).
8. **Порядок AD-30 и критерий компакции не изменены.** Две сессии подряд: `pull` (snapshot — только без
   курсора) → `push` → `pull` до `hasMore:false` → `tickets` → `yjs-exchange` → `compaction`, ровно один push
   за шаг (и ни одного батча в этом прогоне); компакция — по DV этого прогона, носитель delete set остался
   `acked = 0`, вторая компакция — `ALREADY_COMPACTED` (AD-30, AD-34 + Q1).
9. **Conformance исполняется, неисполнимое названо** (AD-44). Матрица `workspaceLifecycle`
   (`contracts/fixtures.yaml:95–109`) прочитана как текст и исполнена на клиентских путях:
   `ownerGetStatus: ALLOWED`, `dataMutations: CONFLICT`, `createInvitation`/`revokeInvitation`/
   `acceptInvitation`: `WORKSPACE_DELETION_IN_PROGRESS`, `ownerRestore` во время саги — тот же код,
   `afterTombstoned.ownerRestore: ALLOWED`. Неисполнимое на клиенте названо с причиной:
   `realtimeTicket: CONFLICT` запрашивает realtime-движок (исполнен в `src/test/contract`),
   `memberSyncEvent: ACCESS_REVOKED` и `ownerSyncEvent: WORKSPACE_LIFECYCLE` — барьер и pull E6-S5, а не
   workspace-срез.
10. **Слои держатся.** `pages`/`widgets` не импортируют `shared/lib`; `heroui-native`, `StyleSheet.create` и
    hex не выходят за `shared/ui`; решения экранов — в чистых функциях и словарях `testID`; `Linking`
    встречается ровно в одном продуктовом файле — `app/invite.tsx` (AD-50, AD-52, AD-53). Доказано тремя
    стражами эпика и `epic8Boundaries`.

## 3. Числа эпика

Полный раздел — § `[E8]` в `measurements.md` (стоит перед § `E4`, как § `[Q1]`, § `[E6]` и § `[E7]`;
`git diff --numstat` по файлу — **102 добавленных строки, 0 удалений**). Дословная команда:

```powershell
npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose
```

| Число | Значение |
| --- | --- |
| Пользователей / сессий AD-30 в прогоне | 2 / 2 |
| Запросов всего (GET / POST / PATCH / DELETE) | 32 (16 / 11 / 2 / 3) |
| Коды ответов | `200` 19, `201` 3, `202` 1, `204` 1, `401` 1, `409` 6, `410` 0, сеть 1 |
| Ключей идемпотентности (различных / запросов с ключом) | 6 / 9 |
| Страниц `GET /workspaces` / чтений `GET /workspaces/{id}` | 2 / 5 |
| Событий `refresh` | 1 |
| `snapshotPages` / `pullPages` / `pushBatches` | 1 / 3 / **0** |
| Тикетов / компакций (с работой) | 2 / 2 (1) |
| Вычищений барьером / вызовов `wipeSessionData` | **0** / **0** |
| Строк после прогона | `notes` 4, `yjs_snapshot` 1, `yjs_updates` 1, `sync_state` 1, `outbox` 0, `access_revocations` 0, `schedules` 0, `occurrences` 0; схема v7 |
| Изменений локальных строк за операции над областью | **0** (восемь таблиц + версия схемы) |
| Медиана времени прогона (5 повторов) | 69,97 мс (изолированные запуски — 68,92 / 70,09 мс; холодная машина — 23,76–81,48 мс: загрузка хоста, а не путь) |

Смысл числа: **сквозной путь «создал область → пригласил двух человек → один принял → переименовал →
удалил сагой → восстановил» стоит 32 запроса, 6 ключей намерений, 5 чтений статуса и ни одного push**, а
локальные данные за это время не меняются ни на строку. Время — хостовое; на устройстве и на сети оно будет
другим (см. § `[E8]`, «что не доказывает»).

## 4. Переписанные старые ожидания (все, с причиной)

Ни одно существующее утверждение не изменено «под код». В этой стори — **их нет**: E8-S7 не меняет
продуктовый код, поэтому ни один файл E1–E7 не правился. Добавлены только новые файлы
(`src/test/epic8/support.ts`, `src/test/epic8/endToEnd.test.ts`,
`src/test/__tests__/epic8Boundaries.test.ts`), раздел § `[E8]` и этот отчёт.

Для полноты эпика — переписанные ожидания предыдущих стори, каждая с причиной (подробности — в «Отчёт по
сборке» соответствующей спеки):

1. **`workspaceSettingsState.test.ts` / `workspacesScreenState.test.ts`** (S2, S6): вход состояний вырос
   (`active`, `WorkspaceRow.lifecycle`) — иначе экран не мог решить, чей бейдж и у кого действие, а резолвер
   проверял бы выдуманные права.
2. **`changes.test.ts`** (S6): `NOTE_UPSERT` общего workspace перестал быть `classified` — заметка общей
   области теперь применяется, и прежнее ожидание описывало E6-S4.
3. **`src/entities/note/model/__tests__/notesListTrash.test.ts`-подобные фикстуры** (S6): в вызовы добавлен
   `workspaceId` — фильтр списка стал параметром контроллера.
4. **`testInfrastructure.test.ts` / `migrations.test.ts`** (S1–S6): ожидания не менялись — схема осталась
   v7, `SESSION_SCOPED_TABLES` — те же восемь таблиц; это утверждение стоит в страже
   `workspaceSwitchBoundary` как положительная проверка.
5. **Два тяжёлых теста репозиториев E7** (транзакционный засев) не трогались: они стабилизированы до этого
   эпика, и E8 их не касался.

## 5. Что эпик **не** доказывает

Каждый пункт назван с причиной, а не умолчанием.

- **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Не делались: уровень поколений и объёма
  документа (AD-35), а не workspace. В клиенте нет ни строки, которая их изображает.
- **Вариант B — durable delete set (контракт 1.2.0).** Удаление в Yjs по-прежнему не подтверждается:
  DS-строка живёт `acked = 0` до смены generation (см. § `[Q1]`, § `[E7]`, § `[E8]`). Нужен payload
  `DURABLE_STATE_VECTOR` из 1.2.0 — эпик его не вводил.
- **Checklist-редактор (R6).** Добавление, удаление, переименование и порядок пунктов не делались: E8 не
  касается документа заметки вовсе.
- **Awareness и курсоры соавторов.** Протокол умеет, UI не делался: ни одного нового экрана присутствия.
- **Поиск, вложения, E2EE, web/PWA.** Deferred спины: поиск — вместе с индексацией, вложения — parent AD-16,
  E2EE — отдельная архитектура ключей, web/PWA — отдельный репозиторий.
- **Приёмка на устройстве и deep link на устройстве.** E8 доказывается на хосте, настоящей SQLite и
  `FakeTransport`; проверены чистый разбор ссылки и тонкий адаптер, а не ОС. Ни кадра, ни жеста.
- **Уборка Q16-хвоста** (двойная кодировка комментариев `src/shared/api/transport.ts`, лишние пакеты
  шаблона) — отдельная работа перед следующим нативным релизом; правка `transport.ts` запрещена границей
  эпика, и он без diff.
- **Долги E4:** исход применения апдейта в мосте (`applyState` теряет типизированный отказ) и цена проверки
  предела документа (полное кодирование на правку). Остаются за редактором.
- **Расхождение стенда: Node `v22.23.4` против 24.x спины.** Все числа и прогоны эпика сняты на том же
  стенде, что § `[E6]`/§ `[E7]`; расхождение названо, а не исправлено (смена Node — отдельное решение).
- **Запоминание активного workspace между рестартами.** Потребовало бы вперёд-миграции ради одного значения;
  схема объявлена неизменной (AR7). Следствие названо: после холодного старта активна PERSONAL, пока
  пользователь не выберет снова.
- **Отправка писем и «скопировать ссылку».** AD-13: клиент не отправляет почту; контракт 1.1.0 не возвращает
  токен приглашения, поэтому владельцу нечего копировать — такой кнопки нет.
- **Передача владения и гранулярные роли.** Контракт 1.1.0 не описывает transfer; AD-11 — две роли.
- **Офлайн-очередь для workspace/участников/приглашений.** AD-18/AD-48: только онлайн, без `outbox` и без
  автоматического повтора.

## 6. Открытые вопросы

1. **Заметки общей области появляются только следующим pull.** Экран, открытый сразу после создания
   области, пуст до ближайшей синхронизации; prefetch по смене активной области не делается (это был бы
   сетевой проход в `DEGRADED`, которого AD-36 избегает).
2. **Имя активной PERSONAL до первого выбора неизвестно** (в SQLite его нет, AD-25): заголовок называет вид,
   а не имя. Названо в S6 и в `deferred-work.md`.
3. **Проводка «активная область → `useNotesList`/prefetch/создание заметки»** не исполняется ни одним
   тестом: рендерера в стеке нет, доказаны чистая цепочка и фильтр на настоящей SQLite (S6).
4. **Счётчика вызовов `wipeSessionData` в композиции нет.** «Вызовов 0» доказано отсутствием эффекта
   (дайджесты таблиц) и статическим стражем; инъекция обёртки в барьер потребовала бы нового порта, которого
   в композиции нет и который эта стори не вводит.
5. **`410` в сквозном сценарии не встречается** (сценарий кончается успешным восстановлением): код исполнен
   в `src/test/contract/workspaceLifecycleFixtures.test.ts` и в тестах S2, но не в § `[E8]`.

## 7. Гейты и границы (2026-11-16, все exit 0)

`npx tsc --noEmit` — 0. `npx oxlint` — 0 предупреждений, 0 ошибок. `npx steiger ./src` — «No problems
found!». `npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose` — 1 файл / 2 теста, строка
`[E8]` в stdout. `npx vitest run src/test/__tests__/epic8Boundaries.test.ts` — 1 файл. `npx vitest run
src/test/contract` — зелёный целиком (включая исполнение `workspaceLifecycle`). `npx vitest run` — полный
прогон зелёный. `npm run ci` — 0.

Границы без diff: `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`, `sync-core.json`),
`ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`; новых зависимостей
нет. `git diff --numstat` по `measurements.md` — 102 добавленных, **0 удалений**. Схема — v7, миграций нет,
`SESSION_SCOPED_TABLES` — те же восемь таблиц. Лимиты (1 048 576 / 921 600 / 524 288 / 16 384), backoff
250…30 000 и ping 25 000 не менялись и не переизмерялись: их пины зелёные, а `src/protocol/` без diff.
Evidence: `evidence/E8-gates.txt`.

## 8. Как читать доказательства

- Поведение — тестами срезов и контроллеров (пути в таблице § 1).
- Границы — статическими стражами (`workspaceBoundary`, `workspaceOnlineOnly`, `workspaceSettingsBoundary`,
  `membersBoundary`, `invitationsBoundary`, `invitationBoundary`, `workspaceSwitchBoundary`,
  `epic8Boundaries`).
- Исход эпика — одним прогоном `src/test/epic8/endToEnd.test.ts` и числом § `[E8]`.
- Решения и отклонения — в «Отчёт по сборке» каждой стори и в `Spec Change Log`/`Review Triage Log` её спеки.

Отчёт не содержит ни email, ни токенов приглашений, ни тел запросов, ни текста заметок (AD-39).
