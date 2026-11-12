# Epic 2 — Authorized content bootstrap: итоговый отчёт приёмки

- **Эпик:** 2 — Authorized content bootstrap (PRD `_bmad-output/planning-artifacts/epic-2/PRD.md`)
- **Дата приёмки:** 2026-11-12
- **HEAD на приёмке:** `59d6b011ffeef3efa36d2615548bdf413c171d09` (`feat(E2-S7): …`)
- **Базовая линия эпика:** `8659389` (пин контракта 1.1.0 и staging-конфиг)
- **Стенд:** staging `https://notespaces-backend-staging.afanasienka.workers.dev/v1`; эмулятор
  `emulator-5554` (AVD `Pixel_9`, Android 17/API 37, x86_64, 4 ГБ RAM); release-APK x86_64
- **Статус приёмки:** **принят** — AC1–AC10 выполнены, гейты зелёные; найден один дефект уровня
  «блокер следующего эпика» (смена аккаунта в одном процессе, AD-37), записан в разделе 7.1 и
  **исправлен пост-фиксом** `fix(E2-S3): reset projection state on logout and account switch`
  (раздел 7.1, «Исправлено»). Код по ходу приёмки не менялся.

## 1. Итог

Эпик закрывает вертикальный срез «вход → личный workspace → реальные заметки → заголовки через
AD-54 → офлайн-чтение». На приёмке это доказано на staging и на release-сборке из закоммиченного
дерева: пользователь входит, видит ровно один `PERSONAL` workspace и 25 реальных `TEXT`-заметок,
заголовки приходят из скачанного Yjs-контента, повторная проверка неизменённой заметки даёт `304`
без применения, авиарежим не выкидывает на вход и не теряет список, бюджет и вытеснение работают
по AD-55, типизированные ошибки и сессия ведут себя по AD-36/AD-37/AD-38. Все пять гейтов — код 0;
границы (кит, hex, `StyleSheet`, сеть в `pages`/`entities`, `shared/lib` в `pages`) — 0 нарушений;
запрещённый объём (realtime, `protocol/`, outbox, sync, редактор) в дереве отсутствует.

## 2. Критерии приёмки эпика (PRD §7)

| # | Критерий | Результат | Чем доказано |
| --- | --- | --- | --- |
| 1 | Вход: регистрация и повторный вход на чистой установке; токены только в SecureStore; сессия восстанавливается; logout чистит данные; отказ refresh → `DEGRADED`, не logout | **выполнен** | Устройство: `adb uninstall` + `adb install` → экран входа (`sign-in-screen`); регистрация через форму → «Всего: 0», ровно один `PERSONAL`; повторный вход после `adb install -r` → 25 заметок. Явный logout → экран входа; холодный старт без сети после logout остаётся на экране входа. Авиарежим → баннер `DEGRADED`, список 25, экрана входа нет. Тесты: `machine.test.ts` (27), `controller.test.ts` (22), `secureStoreVault.test.ts` (6), `signInState.test.ts` (17) |
| 2 | Реальный список: ровно один `PERSONAL` и все страницы `GET /workspaces/{id}/notes`; `count` совпадает, дублей нет | **выполнен** | Staging-probe: `GET /workspaces` → 1 `PERSONAL`/`READY` (`01M75ZGGNQ9419TA45QD8SFEFF`); `GET /workspaces/{id}/notes` → 200, 1 страница, 25 элементов, 25 уникальных id, все `TEXT`, `lifecycle=READY`. Устройство: «Всего: 25» = 25 строк, дублей нет. Тесты пагинации: 3 страницы 100/100/50 → 250, обрыв на второй → 100 строк |
| 3 | Заголовки: для видимого окна `GET /notes/{id}/content`, `title` в строке; до этого плейсхолдер; повторный prefetch → `304` без применения | **выполнен** | Устройство: 1-й проход `applied=21 bytes=1762`, догрузка `applied=2 bytes=168` → заголовки `staging hitl`; 2-й холодный старт `notModified=23 applied=0 bytes=0`. До загрузки — плейсхолдер «Текст · <дата>» (S5, `E2-S5-device-0-before.png`). Staging: strong/weak/`*` → `304` без тела, устаревший ETag → `200`. Vitest: `conditional`-матрица 8 строк, `bootstrap.test.ts` (14), `contentPrefetch.test.ts` (14) |
| 4 | Офлайн: список и скачанные заголовки из SQLite, ноль сетевых вызовов на экране списка, не разлогинивает | **выполнен** | Устройство: `force-stop` + авиарежим + старт → «Всего: 25», заголовки `staging hitl`, баннер «Нет связи — доступно только прочитанное», `sign-in-screen` отсутствует; в logcat за старт — только `Running "main"`, ни одной строки `[content] prefetch` (prefetch выключен в `DEGRADED`). Сеть возвращена → баннер исчез (`AUTHENTICATED`), `notModified=22 applied=0`. Grep: `(?<![A-Za-z])fetch\(` в `src/pages`+`src/entities` — 0 |
| 5 | Prefetch и бюджет: окно не тянет весь workspace; 2 параллельных, ≤10/с; сессия ≤12 MiB; LRU-вытеснение не трогает защищённые строки | **выполнен** | Устройство: окно **23 id из 25**, `maxInFlight=2`, 1930 байт, 23 снапшота. Тесты: `window.test.ts` (15), `queue.test.ts` (16), `rateLimiter.test.ts` (9), `sessionBudget.test.ts` (10), `eviction.test.ts` (12), `candidates.test.ts` (10), `budgetMeasurements.test.ts` (1000 × 100 KiB → 102 400 048 → 67 072 048 байт, 345 вытеснено, 14/14 защищённых). Числа — `measurements.md` § S2.5/S2.6/S2.8 |
| 6 | Ошибки: `404`/`409` терминальны, `429`/`503` с jitter и `Retry-After`, `401` — один refresh, неизвестный код → `Unsupported` | **выполнен** | Тесты: `errors.test.ts` (32: 404/409 non-retryable, 429/503 retryable, неизвестный код → `UNSUPPORTED`), `retry.test.ts` (6: full jitter, `Retry-After`), `client.test.ts` (25: 404 без повтора, 503 до 3 попыток, `onUnauthorized` ровно один раз, второй `401` терминален), `bootstrap.test.ts` (404/409 → `unavailable`, без записи снапшота). Живая проба: `GET /notes/{unknown}/content` → `404 application/problem+json`, `code=NOT_FOUND` |
| 7 | Гейты и границы: `ci` — 0; grep — 0; дерево чистое, каждая стори закоммичена с id | **выполнен** | `tsc`/`oxlint`/`steiger`/`vitest`/`ci` — код 0 (раздел 3); границы — 0 нарушений (раздел 4); `git status --porcelain` — только неотслеживаемый скриншот оркестратора; коммиты `feat(E2-S1…S7)` на месте (раздел 9) |
| 8 | Отчёт: стори и коммиты, замеры prefetch/304/бюджета, отклонения, открытые вопросы; staging email без пароля | **выполнен** | Этот файл; `measurements.md` § S2.5/S2.6/S2.7/S2.8; email — раздел 10, пароль не приводится нигде |

## 3. Гейты: дословный вывод и коды возврата

```
npx tsc --noEmit                    -> 0  (без вывода)
npx oxlint                          -> 0  Found 0 warnings and 0 errors.
                                           Finished in 67ms on 180 files with 97 rules using 20 threads.
npx steiger ./src                   -> 0  √ No problems found!
npx vitest run                      -> 0  Test Files  49 passed (49)
                                           Tests  577 passed (577)
                                           Duration  5.52s
npm run ci                          -> 0  (typecheck && lint && steiger && test — все четыре внутри, код 0)
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
                                    -> 0  BUILD SUCCESSFUL in 23s
                                           567 actionable tasks: 21 executed, 546 up-to-date
adb -s emulator-5554 uninstall com.sasaafanasienka.notespacesapp -> 0  Success
adb -s emulator-5554 install -r android\app\build\outputs\apk\release\app-release.apk -> 0  Success
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity -> 0  Status: ok
```

`npx steiger` без аргумента по-прежнему падает (`ERR_TTY_INIT_FAILED`, код 1) — это свойство CLI,
гейт остаётся `steiger ./src` (зафиксировано ещё в E2-S1). Предупреждения Node о
`MODULE_TYPELESS_PACKAGE_JSON`/`configLoader: 'native'` — предупреждения инструментов, не ошибки.

## 4. Доказательство границ (фактический вывод)

```powershell
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'heroui-native'
  -> 6 файлов, все в src/shared/ui (button, input, provider, skeleton, text, index); вне shared/ui — 0
Select-String ... -Pattern 'StyleSheet\.create'
  -> 0 совпадений (слово StyleSheet встречается только в комментариях, и там сказано, что его нет)
Select-String ... -Pattern '#[0-9a-fA-F]{3,8}\b'
  -> 60 совпадений в 2 файлах: src/shared/ui/tokens/tokens.generated.ts (58) и
     src/shared/ui/tokens/__tests__/contrast.test.ts (2); вне tokens — 0
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'
  -> 0 совпадений
Select-String ... src\pages,src\entities -Pattern '(?<![A-Za-z])fetch\('   -> 0
Select-String ... src\pages,src\entities -Pattern 'fetch\('               -> 2 (это имена
     useNoteContentPrefetch(, а не вызовы сети); axios|NetInfo -> 0
Select-String ... src -Pattern 'yjs_updates'
  -> 32 совпадения: budget/accounting.ts и budget/candidates.ts (условная проверка через
     sqlite_master, AD-29), их тесты и комментарии; в миграциях — 0
Select-String -Path (Get-ChildItem src\shared\lib\storage\migrations -Recurse -Include *.ts).FullName -Pattern 'yjs_updates'
  -> 0
```

Запрещённый объём (AC8):

```
src/protocol/                 -> каталога нет
src/widgets/                  -> каталога нет (пустых срезов нет: src = entities, features, pages, shared, test)
WebSocket                     -> 0 совпадений в src
useQuery / TanStack Query     -> 0
axios                         -> 0 (нет ни в коде, ни в package.json)
sync/push, sync/pull          -> 1 совпадение — комментарий в shared/lib/sync/__tests__/projection.test.ts
outbox                        -> только условная проверка в budget/candidates.ts и таблица, созданная тестом;
                                 реализации outbox нет
react-native-get-random-values-> 0 импортов, 1 упоминание в комментарии shared/lib/core/ulid.ts
yjs_updates (миграции)        -> 0
```

Зависимости: `git diff 8659389 -- package.json` добавляет ровно три точных пина —
`expo-secure-store: 58.0.2`, `yjs: 13.6.33`, `lib0: 0.2.120`; иных новых пакетов нет
(`isomorphic.js` 0.2.5 — транзитивная зависимость `yjs`, отмечена в отчёте E2-S4).

Дерево: `git status --porcelain` — только `?? _bmad-output/implementation-artifacts/evidence/E2-demo-emulator-2026-11-12.png`
(файл оркестратора, не коммитится). Масштаб эпика: 180 файлов, +25 386 / −209 строк от `8659389`.

## 5. Числа: prefetch, `304`, бюджет

Полные разделы — `measurements.md` § S2.5, S2.6, S2.7 и новая сводка § S2.8.

### Тесты (команды указаны рядом с числом)

| Метрика | Значение | Команда |
| --- | --- | --- |
| окно / запросы (25 заметок, 10 видимых) | 25 id, 25 запросов `200`, применено 25, дублей 0 | `npx vitest run src/entities/note/model/__tests__/contentPrefetch.test.ts` |
| параллельность | `maxInFlight=2` | там же |
| фактическая частота | 3.93/с при задержке 250 мс; 10/с и максимум 10 стартов в секунду без задержки | там же, строки `[S2.5]`/`[S2.5-rate]` |
| `304` во второй ревизии | 25 из 25, применений 0, байтов 0 | там же |
| скачано за первую ревизию | 2025 байт `update` | там же |
| остановка по бюджету сессии | 243 байта = 3 заметки, `stoppedReason=budget` | там же, строка `[S2.5-budget]` |
| бюджет устройства / сессии / заметки | 64 MiB / 12 MiB / 512 KiB | `src/shared/config/content.ts` + `content.test.ts` |
| вытеснение 1000 × 100 KiB | 102 400 048 → 67 072 048 байт, 345 заметок, 14/14 защищённых, 85–89 мс | `npx vitest run src/shared/lib/content/budget/__tests__/budgetMeasurements.test.ts` |
| кандидатов нет | 307 200 → 307 200 байт, `no-candidates`, 0 удалений, `budgetExhausted=true` | там же, строка `[S2.6-empty]` |

### Устройство (release x86_64, `emulator-5554`, staging)

| Метрика | Значение | Откуда |
| --- | --- | --- |
| окно | **23 id из 25** (7 видимых + 2 экрана вперёд) | `[content] prefetch window=23` |
| первый проход | 23 запроса `200`, применено 23, **1930 байт** | `window=21 … applied=21 bytes=1762` + `window=23 … applied=2 bytes=168` |
| повторный проход | **23 из 23 — `304`**, применено 0, байтов 0 | `window=23 … notModified=23 applied=0 bytes=0` |
| параллельность | `maxInFlight=2` | там же |
| снапшоты | 23 строки, 1930 байт (83.9 байта на заметку), 0.0029 % бюджета | диагностика prefetch |
| бюджет | 67 108 864 байт, `evicted=0`, `exhausted=false` | там же |
| холодный старт (n = 6, первый отброшен) | **медиана 915 мс**, p90 1276 мс; первый запуск после чистой установки 4539 мс (отброшен) | `adb shell am start -W` ×7 |

## 6. Матрица сессии и ошибок

| Сценарий | Ожидание | Способ проверки | Результат |
| --- | --- | --- | --- |
| (а) сетевой отказ refresh | `DEGRADED`, список доступен | устройство: авиарежим + холодный старт | 25 строк из SQLite, баннер `DEGRADED`, экрана входа нет; тест `controller.test.ts` |
| (б) отказ сервера на refresh | `REJECTED`, данные на месте, только чтение, экран входа | тесты `machine.test.ts` (4 состояния × переходы), `controller.test.ts` (401/409 → `REJECTED`, wipe не вызывается); staging-проба replay → `409 TOKEN_REUSE_DETECTED` | на **устройстве не воспроизведено** — см. раздел 7 |
| (в) явный logout | полный wipe, `LOGGED_OUT` | устройство: «Выйти» → подтверждение → экран входа; отмена не меняет состояние; холодный старт без сети после logout остаётся на входе; тест `controller.test.ts` («wipes notes, snapshots and sync_state in one transaction») | выполнено |
| (г) перезапуск без сети | `DEGRADED`, не logout | устройство: airplane + `force-stop` + старт | выполнено (см. (а)) |
| `404` / `409` терминальны | без повтора | `errors.test.ts`, `client.test.ts` («does not retry a 404»), `bootstrap.test.ts` (404/409 → `unavailable`, снапшот не пишется) + живая проба `404` на staging | выполнено |
| `429` / `503` с jitter и `Retry-After` | повтор с задержкой | `retry.test.ts` (full jitter, `Retry-After`, только GET), `client.test.ts` (503 до `HTTP_MAX_ATTEMPTS`, `Retry-After` в мс) | выполнено |
| `401` — ровно один refresh | single-flight | `client.test.ts` («calls onUnauthorized once and retries once with a fresh token», второй 401 терминален), `controller.test.ts` (3 параллельных 401 → 1 refresh) | выполнено |
| неизвестный `problem.code` | `Unsupported` | `errors.test.ts` («turns an unknown code into UNSUPPORTED instead of mapping it»; неразборчивое тело — тоже) | выполнено |

### Staging-пробы (`System.Net.Http.HttpClient` + `TryAddWithoutValidation`)

| Проба | Результат |
| --- | --- |
| `GET /me` без токена | `401`, `application/problem+json`, `code=UNAUTHORIZED` |
| `POST /auth/login` | `200`, `TokenPair` (`tokenType=Bearer`), access/refresh получены |
| `GET /workspaces` | `200`, 1 элемент, `kind=PERSONAL`, `lifecycle=READY`, id `01M75ZGGNQ9419TA45QD8SFEFF` |
| `GET /workspaces/{id}/notes?limit=50` | `200`, 1 страница, 25 элементов, 25 уникальных id, все `TEXT`; ключи страницы — `items`, `nextCursor` |
| `GET /notes/{id}/content` | `200`, ETag `"ncb1.aQWa9ZohjlLiRYRCoi8n30SNa_3_mUIXRTmuitiIXYM"`, тело 237 байт |
| `If-None-Match: "<etag>"` (strong) | `304`, тело 0 байт |
| `If-None-Match: W/"<etag>"` (weak) | `304`, тело 0 байт |
| `If-None-Match: "<устаревший ncb1>"` | `200`, тело 237 байт |
| `If-None-Match: *` | `304` |
| `If-None-Match` без кавычек / мусор | `200` (значение игнорируется, не 4xx) |
| `GET /notes/{unknown ULID}/content` | `404`, `application/problem+json`, `code=NOT_FOUND` |
| **`curl.exe` с тем же ETag** | **`200` — ложный**: трасса curl показывает `If-None-Match: ncb1.…` без кавычек (PowerShell/`cmd` съедают кавычки), сервер значение не парсит; тот же запрос через `HttpClient` — `304`. Это и есть причина правила «только `HttpClient`, не `curl.exe`» (AR13) |

Отдельный эксперимент на одноразовом аккаунте `e2s8-probe-20261112151523@example.com` (HTTP, без
устройства) — область отзыва refresh-семейства:

```
register -> 200; login (вторая сессия) -> 200
refresh A (rotate) -> 200; refresh B (rotate) -> 200
replay старого A с другим requestId -> 409 TOKEN_REUSE_DETECTED  (семейство A отозвано)
refresh B2 после отзыва A -> 200; GET /me с B2 -> 200; logout B -> 204
refresh первой сессии после второго login -> 200
```

Вывод: семейства независимы по каждой login-сессии, и повторный login не инвалидирует прежние
сессии. Именно поэтому destructive-replay на приёмочном аккаунте недопустим (он отозвал бы только
свою цепочку, но приёмочную сессию можно потерять), а на устройстве сценарий (б) требует
refresh-токена самого устройства — см. раздел 7.

## 7. Найденные дефекты

### 7.1 Блокер: смена аккаунта в одном процессе ломает список до перезапуска (AD-37) — **исправлено**

- **Статус:** **исправлено**, коммит `c71d509` — `fix(E2-S3): reset projection state on logout and account
  switch` (единственный коммит пост-фикса; он же — HEAD после приёмки `46b74ea`). Отчёт пост-фикса:
  `epic-2/stories/E2-S3-workspace-and-notes-projection.md`, раздел «Пост-фикс приёмки: смена
  аккаунта».
- **Причина (подтверждена тестом, не по догадке).** Состояние проекции — синглтон процесса
  (`getProjectionRefresher`), и оно не было скоуплено сессией: `workspaceId` прошлого пользователя
  переживал выход. Сброс вызывался эффектом `useActiveWorkspace`, а на `LOGGED_OUT`/`REJECTED` gate
  уже размонтировал экран, поэтому эффект не выполнялся. Новый вход видел `workspaceId != null`,
  пропускал `GET /workspaces` и сразу шёл в `/workspaces/{чужой}/notes` → 404; в этом состоянии он
  и оставался, поэтому «Обновить ещё раз» не помогал.
- **Фикс.** Состояние проекции (workspace, снимок, текущий проход) скоупится поколением сессии:
  смена `epoch` забывает его **до** первого запроса внутри `shared/lib/sync/projection.ts`
  (`getEpoch` приходит аргументом — `shared/lib/session` движок не импортирует), проход прошлой
  сессии теряет право писать строки и публиковать снимок. Дополнительно в `app/_layout.tsx`
  появился всегда смонтированный `ProjectionSessionScope`: сброс на смене `epoch` и в состояниях
  `LOGGED_OUT`/`REJECTED` (последнее важно — `REJECTED` поколение не меняет, а вход другим
  аккаунтом за ним возможен). Эффект сброса из `useActiveWorkspace` убран: у экрана этой
  обязанности больше нет.
- **Тесты (+3, 580 в 49 файлах).** Смена аккаунта в одном процессе A(25) → logout → B(25) без
  сброса снаружи (на коде до фикса падает: запрос уходил в workspace A); ответ, пришедший после
  logout, отбрасывается и `workspaceId` не воскресает; `REJECTED` без смены `epoch` → следующий
  вход перерезолвит workspace. Регрессия (`DEGRADED`-холодный старт, офлайн-резолв из кэша, вход
  на пустой базе a46cd05) зелёная.
- **Устройство (release x86_64).** `install -r` → B(25) → выход → A(25 сразу) → выход → B(25 сразу,
  шаг дефекта) → выход → A(25) → `force-stop`/старт (25) → авиарежим-холодный-старт (25 из кэша,
  баннер `DEGRADED`, экрана входа нет) → сеть обратно (баннер исчез). Ни одного 404 в интерфейсе.
  Скриншот: `evidence/E2-S3-fix-account-switch.png`.
- **Прежний симптом (для истории).** После logout вход другим аккаунтом в том же процессе давал
  «Всего: 0» и баннер «Не удалось обновить заметки: Request failed: NOT_FOUND (HTTP 404)»; после
  `force-stop` + запуска — 25 строк. Воспроизведений: 3 (2026-11-12: регистрация B после logout A;
  logout B → вход A; logout A → вход B). Сервер не при чём: под каждым аккаунтом `GET /workspaces`
  → 1 `PERSONAL`, `GET /workspaces/{свой id}/notes` → `200`; 404 приходил только на чужой id.
- **Доказательство до фикса:** `evidence/E2-S8-account-switch-404.png`; шаги воспроизведения —
  раздел 10.

### 7.2 Риск: `unavailable`-строка («контент не загружен, нужна сеть») не показана на устройстве

Унаследовано из E2-S7 и подтверждено на приёмке: при 25 заметках и бюджете 64 MiB вытеснения нет
(`evicted=0`), staging отдаёт `200`/`304`, заметки с `404` в аккаунтах нет. Подпись и
`testID note-row-content-unavailable` проверены только `noteRowFormat.test.ts` и проводкой
`contentStateFor`. Запись остаётся в `deferred-work.md` (синтетическое вытеснение или одноразовая
заметка с `404` — следующий проход).

### 7.3 Наблюдение: расхождение счётчиков prefetch на устройстве

В строке `[content] prefetch …` счётчик `requests` на единицу меньше `applied`/`notModified`
(например, `requests=21 notModified=23`): снимок «до» берётся уже после старта первого запроса.
На поведение не влияет, но при чтении чисел это нужно учитывать (отмечено в S2.5 и S2.8).

### 7.4 Наблюдение: у страницы заметок нет поля `count`

`GET /workspaces/{id}/notes` возвращает `items` + `nextCursor` (проверено на staging). «`count`
совпадает» в AC1 — это счётчик строк локальной проекции на экране («Всего: 25»), а не поле ответа.
Формулировку AC стоит уточнить в следующем эпике.

### 7.5 Наблюдение: разброс замерных чисел между прогонами

`ratePerSecond` 3.81 → 3.93, `durationMs` вытеснения 38 → 85–89 мс при неизменном коде и
инвариантах. Это I/O и планировщик стенда; числа S2.5/S2.6 не переписаны, повторный прогон
опубликован в S2.8.

## 8. Отклонения от плана и причины

1. **Приёмочный аккаунт на устройстве — новый, зарегистрированный через экран входа.**
   AC1 требует регистрацию через форму, а 25 заметок у нового аккаунта могут появиться только
   seeding'ом (PRD §6). Поэтому: `adb uninstall` + `install` → регистрация
   `notespaces.e2s8b.20261112152142@example.com` через `sign-in-register` → ровно один `PERSONAL`
   (проверено API) → 25 прогонов `staging-hitl-smoke.mjs` (25/25 `HITL PASS`; 24 из них — за
   534 с) → 25 заметок `TEXT` в личном workspace. Приёмочный аккаунт из `.env.local` с уже
   засеянными 25 заметками
   (`01M75ZGGNQ9419TA45QD8SFEFF`) использован для staging-проб и как второй аккаунт в проверке
   смены пользователя. Оба аккаунта дают «Всего: 25».
2. **Сценарий `REJECTED` на устройстве не воспроизведён.** Причины, проверенные по ходу:
   (а) `adb root` → `adbd cannot run as root in production builds`; (б) `/data/data/…` недоступен
   shell'у (`Permission denied`), APK release и не debuggable, `run-as` недоступен; (в) токены
   живут только в SecureStore (Keystore) и не логируются (AD-39, тесты на перехват `console`), а
   refresh-семейства независимы по login-сессиям (эксперимент раздела 6) — значит, replay на
   отдельной HTTP-сессии не отзовёт семейство устройства. `REJECTED` подтверждён тестами
   (`machine.test.ts`, `controller.test.ts`: 401/409 → `REJECTED`, wipe не вызывается) и
   staging-пробой `409 TOKEN_REUSE_DETECTED`. Для проверки на устройстве нужен debug-вариант с
   тестовым хуком или отзываемое семейство в контракте — кандидат в следующий эпик.
3. **Release-сборка пересобрана, но Gradle выполнил `:app:assembleRelease` как UP-TO-DATE**
   (546 из 567 задач): исходники после `59d6b01` не менялись, `git status` чист (кроме
   неотслеживаемого PNG оркестратора). Команда и код 0 зафиксированы; APK от 2026-11-12 14:59
   собран из того же дерева.
4. **Скриншотов четыре, а не больше.** Снято только то, что доказывает матрицу: список 25,
   офлайн-`DEGRADED`, экран входа после logout, репродукция дефекта 7.1. Остальные экраны уже
   покрыты `evidence/E2-S2…S7`.
5. **`yjs_updates` встречается в `src` (32 совпадения), но не в миграциях.** Это осознанная
   условная проверка `acked`/`quarantined` через `sqlite_master` (AD-29) и таблицы, создаваемые
   тестами; AC8 требует отсутствия **в миграциях** — там 0.

## 9. Стори, коммиты, проверки

| Стори | Коммит | Что проверено | Гейты |
| --- | --- | --- | --- |
| E2-S1 Фундамент | `cb8fe2c` feat(E2-S1) | Контракт 1.1.0 и единственная точка импорта типов, 13 констант лимитов, `shared/api` (transport/client/errors/retry), миграция v2 `yjs_snapshot`, BLOB, тест-инфраструктура без сети, фикстуры контракта | `tsc`/`oxlint`/`steiger`/`vitest`/`ci` = 0 |
| E2-S2 Сессия и вход | `6e0d4cb` feat(E2-S2) | 4 состояния, SecureStore 58.0.2, single-flight refresh с `requestId`, `epoch`, экран входа, gate, пересборка release x86_64, staging-probe (включая destructive replay только на одноразовом аккаунте) | 0 |
| E2-S3 Workspace и проекция | `5b4baed` feat(E2-S3) + `a46cd05` fix(E2-S3) | Резолв ровно одного `PERSONAL`, постраничная выгрузка, `upsertMany` без `title`, удаление `DEFAULT_WORKSPACE_ID`, на устройстве «Всего: 25» | 0 |
| E2-S4 Контент и заголовок | `5dcaca2` feat(E2-S4) | Свой base64 на фикстурах, `Y.Doc` + guard'ы generation/schema, ETag/`304`, снапшот, `title` 300 мс, staging-probe strong/weak/stale/404 | 0 |
| E2-S5 Prefetch окном | `cda3676` feat(E2-S5) | Окно видимых + 2 экрана, 2 (max 4) параллельных, ≤10/с, 12 MiB, ≤512 KiB, отмена/пауза, замеры S2.5 | 0 |
| E2-S6 Бюджет и вытеснение | `918102d` feat(E2-S6) | 64 MiB, учёт `length(state)`, LRU + 7 дней, защищённые строки, «кандидатов нет → стоп», сериализованный писатель, замеры S2.6 | 0 |
| E2-S7 Экран списка | `59d6b01` feat(E2-S7) | Реальная проекция, заголовки по мере prefetch, пометки, состояния, sign-out, офлайн, замеры S2.7 | 0 |
| E2-S8 Приёмка | `46b74ea` docs(E2-S8) | AC1–AC10, staging, устройство, сводка S2.8, отчёт | `tsc`/`oxlint`/`steiger`/`vitest`/`ci` = 0 |
| Пост-фикс приёмки | `c71d509` fix(E2-S3) | Смена аккаунта в одном процессе (AD-37): состояние проекции скоупится поколением сессии, `ProjectionSessionScope`; +3 теста (580 всего), устройство A→B→A→офлайн | 0 |

Подготовка эпика: `8659389` (пин контракта и staging-конфиг), `c251e12` (нарезка на 8 сторий),
`6592056` (PRD и промпт), `7a3a7ba` (AD-55 в spine).

**HEAD:** `c71d509` — `fix(E2-S3): reset projection state on logout and account switch`; тесты 580,
гейты 0, дерево чистое; `code` после приёмки не менялся ничем, кроме этого пост-фикса.

## 10. Воспроизведение

```powershell
# гейты (из корня проекта)
npx tsc --noEmit; npx oxlint; npx steiger ./src; npx vitest run; npm run ci

# release-сборка и установка
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
adb -s emulator-5554 install -r app\build\outputs\apk\release\app-release.apk

# чистая установка и вход
adb -s emulator-5554 uninstall com.sasaafanasienka.notespacesapp
adb -s emulator-5554 install -r app\build\outputs\apk\release\app-release.apk
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
#   экран входа: sign-in-email / sign-in-password / sign-in-register (или sign-in-submit)
#   email приёмочных аккаунтов — ниже; пароли в отчёте не приводятся

# офлайн
adb -s emulator-5554 shell cmd connectivity airplane-mode enable
adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb -s emulator-5554 shell cmd connectivity airplane-mode disable

# счётчики prefetch/304
adb -s emulator-5554 logcat -c
#   … холодный старт …
adb -s emulator-5554 logcat -d -s ReactNativeJS:V | Select-String 'prefetch'

# холодный старт ×7 (первый отброшен)
1..7 | ForEach-Object {
  adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
  adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
}

# репродукция дефекта 7.1
#  1) войти аккаунтом A; 2) «Выйти» → подтвердить; 3) войти аккаунтом B в том же процессе
#  -> «Всего: 0» + «NOT_FOUND (HTTP 404)»; 4) force-stop + старт -> 25 строк
```

Seeding (единственный разрешённый способ, PRD §6; backend-репозиторий не менялся):

```powershell
cd C:\DIY\notespaces\notespaces-backend
$env:STAGING_EMAIL = '<email>'; $env:STAGING_PASSWORD = '<password>'
1..25 | ForEach-Object { node scripts/staging-hitl-smoke.mjs }   # 25/25 HITL PASS
```

Staging-аккаунты (только email):

- приёмочный, уже засеянный: **notespaces.e2e.20261111215646@example.com**, workspace
  `01M75ZGGNQ9419TA45QD8SFEFF`, 25 × `TEXT`;
- зарегистрирован на устройстве в этой приёмке и засеян 25×:
  **notespaces.e2s8b.20261112152142@example.com**, workspace `01M77VA7J915M9ZVYYHYK2ED6A`,
  25 × `TEXT`;
- одноразовый для HTTP-эксперимента с семейством refresh: `e2s8-probe-20261112151523@example.com`.

Все staging-пробы — только `System.Net.Http.HttpClient` + `TryAddWithoutValidation`. Пароли не
печатались ни в логах, ни в этом отчёте; `.env.local` в коммит не входит.

## 11. Что сознательно не вошло (и почему)

| Не вошло | Почему |
| --- | --- |
| Realtime WebSocket, тикеты `/realtime-ticket` | Следующий эпик: требует `protocol/`, тикетов и сходимости; этот эпик заканчивается на чтении (PRD §4) |
| `src/protocol/`, sync-движок (`sync/push`/`sync/pull`), change feed | Тот же следующий эпик; в дереве отсутствуют |
| Outbox и локальные мутации | Запись контента не входит; таблицы `outbox` нет, защита строк проверяется условно (AD-29) |
| Редактор/WebView, совместное редактирование, компакция tail | R7 вне объёма; заголовок только читается из `Y.Text` |
| Создание, удаление и восстановление заметок | Не входит; удалённая сервером заметка локально остаётся (известное ограничение S3) |
| Checklist, расписание и occurrence | Вне объёма; в API есть, клиент не использует |
| Shared workspace и приглашения | Только личный `PERSONAL`; `SHARED` игнорируется при резолве |
| Поиск | Вне объёма |
| Вложения | Вне объёма |
| Push-уведомления | Вне объёма |
| TanStack Query (AD-51) | Запрещён: единственный кэш — SQLite; `useQuery` — 0 совпадений |
| Sentry, E2EE | Вне объёма эпика |
| Починка найденного дефекта 7.1 «по ходу» | Приёмка не меняет код; дефект был записан с репродукцией и предложением правки, исправлен **отдельным** коммитом пост-фикса `fix(E2-S3): reset projection state on logout and account switch` (раздел 7.1) |
| Изменения backend, контракта, пуш в remote, релиз в стор | Вне объёма приёмки |

## 12. Открытые вопросы

1. ~~**Сброс workspace при смене пользователя (дефект 7.1).**~~ **Закрыт пост-фиксом**
   `fix(E2-S3): reset projection state on logout and account switch`: сброс перенесён в состояние
   самого движка (по смене `epoch`) и в наблюдатель уровня приложения (`app/_layout.tsx`,
   `ProjectionSessionScope`), регрессионный тест «logout → login другим аккаунтом в одном
   процессе» добавлен и проверен на устройстве. Открытых вопросов по 7.1 нет.
2. **Как проверять `REJECTED` на устройстве.** Нужен либо debug-вариант с тестовым хуком,
   либо контрактный способ отозвать семейство (например, «выйти на всех устройствах»), иначе
   сценарий остаётся тестовым.
3. **`unavailable`-строка на устройстве** (7.2): синтетическое вытеснение на малом бюджете или
   одноразовая заметка с `404` — кандидат в следующий проход.
4. **`count` в контракте** (7.4): поле отсутствует; если продукту нужен серверный total, это
   изменение контракта, а не клиента.
5. **Порог скролла и холодного старта** остаются прежними (S1.6/S2.7); на приёмке скролл не
   перемерялся — числа S2.7 сняты на том же дереве `59d6b01` и не переписывались.
6. **Схема `outbox`** (из E2-S6): имена колонок `entity_id`/`state` — предположение; сверить с
   миграцией sync-эпика.

## 13. Артефакты

- Отчёты сторий: `_bmad-output/implementation-artifacts/epic-2/stories/E2-S1…S8`.
- Замеры: `_bmad-output/implementation-artifacts/measurements.md` (§ S2.5, S2.6, S2.7, **S2.8**).
- Скриншоты приёмки (`_bmad-output/implementation-artifacts/evidence/`):
  `E2-S8-notes-list-25.png`, `E2-S8-offline-degraded.png`, `E2-S8-sign-in-after-logout.png`,
  `E2-S8-account-switch-404.png`, `E2-S3-fix-account-switch.png` (пост-фикс: смена аккаунта, 25
  строк без перезапуска).
- Отложенная работа: `_bmad-output/implementation-artifacts/deferred-work.md` (пункт про смену
  аккаунта снят пост-фиксом; остаётся `unavailable`-строка).
- Отчёт стори приёмки: `_bmad-output/implementation-artifacts/epic-2/stories/E2-S8-epic-acceptance.md`
  (раздел «Отчёт по сборке»).
