---
story: E2-S8
epic: 2
title: "Приёмка Epic 2 — сквозные сценарии staging и эмулятора, матрица ошибок и сессии, границы, сводные числа, финальный отчёт"
status: done
baseline_commit: 8659389
depends_on: [E2-S1, E2-S2, E2-S3, E2-S4, E2-S5, E2-S6, E2-S7]
ad: [AD-15, AD-24, AD-36, AD-37, AD-38, AD-44, AD-45, AD-54, AD-55]
requirements: [R1, R2, R5, R8, R14, R9, NFR1, NFR2, NFR3, NFR5, NFR6, NFR7]
---

# E2-S8 — Приёмка Epic 2: сквозные сценарии, границы, замеры и отчёт

## Цель

Доказать на staging и эмуляторе, что эпик выполнен целиком: вход, личный workspace, реальные заголовки через AD-54, офлайн-чтение, `DEGRADED` вместо logout, бюджет и вытеснение, типизированные ошибки, зелёные гейты и границы, — и собрать итоговый отчёт с числами и отклонениями.

## User story

Как владелец продукта, я хочу получить доказуемый результат эпика — сценарии, числа и отчёт, — чтобы принять эпик, а не поверить на слово.

## Acceptance Criteria

**AC1 — вход и реальный список**
**Given** чистая установка release-сборки x86_64,
**When** регистрирую новый staging-аккаунт и вхожу,
**Then** создаётся ровно один `PERSONAL` workspace, загружаются все страницы `GET /workspaces/{id}/notes`, в списке 20–25 реальных заметок, `count` совпадает, дублей нет,
**And** повторный вход тем же аккаунтом после `adb install -r` поверх той же сборки даёт тот же результат; регистрация и вход выполняются через экран входа (E2-S2), а не через прямой HTTP.

**AC2 — заголовки и `304`**
**Given** открытый список,
**When** прокручиваю видимое окно,
**Then** плейсхолдеры сменяются заголовками для видимого окна, а для неизменённой заметки повторная проверка даёт `304` и не применяет контент,
**And** доказательство собрано двумя путями: vitest на `conditional`-матрице фикстур (matching/weak/wildcard/stale/generation change/404/409/unparseable) и staging-probe `System.Net.Http.HttpClient` с `TryAddWithoutValidation` (strong, `W/"…"`, устаревший ETag), с явной отметкой, что `curl.exe` в этой среде теряет кавычки и даёт ложный `200`.

**AC3 — офлайн**
**Given** первое успешное заполнение,
**When** включаю авиарежим и перезапускаю приложение,
**Then** список 20–25 заметок и уже скачанные заголовки читаются из SQLite, ни одного сетевого вызова на экране списка, приложение не разлогинивается (`DEGRADED`, если refresh не удался),
**And** после выключения авиарежима следующий refresh переводит сессию обратно в `AUTHENTICATED` и проекция обновляется.

**AC4 — матрица сессии**
**Given** staging и release-сборка,
**When** выполняю сценарии,
**Then** (а) сетевой отказ refresh → `DEGRADED`, список доступен; (б) отказ сервера на refresh → `REJECTED`, данные на месте, только чтение, экран входа; (в) явный logout → полный wipe и `LOGGED_OUT`; (г) перезапуск без сети → `DEGRADED`, не logout,
**And** каждый пункт подтверждён тестом или staging-пробой, способ указан в отчёте,
**And** destructive-проверка replay refresh (другой `requestId` → `409`, семейство отозвано) выполняется **только на одноразовом аккаунте**, созданном непосредственно для пробы: на приёмочном аккаунте она отозвала бы токены и сломала приёмку.

**AC5 — лимиты, бюджет и числа**
**Given** прогоны эпика,
**When** смотрю итоговые числа,
**Then** в `measurements.md` есть разделы S2.5 (prefetch: запросы, максимум параллельности, частота, `304`/`200`, байты, точка остановки по бюджету сессии), S2.6 (бюджет: байты до/после, вытеснено заметок, сохранено защищённых строк, длительность) и S2.7 (холодный старт с реальными заметками),
**And** у каждого числа указана команда/тест, которым оно получено; оценивания «на глаз» нет.

**AC6 — матрица ошибок**
**Given** типизированные ошибки,
**When** проверяю поведение,
**Then** `404`/`409` терминальны и не ретраятся, `429`/`503` ретраятся с jitter и `Retry-After`, `401` вызывает ровно один refresh (single-flight), неизвестный `problem.code` → `Unsupported`,
**And** в отчёте есть тест на каждый пункт и одна живая проба `404` на staging (неизвестный `noteId` в `GET /notes/{id}/content`).

**AC7 — гейты и границы**
**Given** финальное дерево,
**When** прогоняю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0; вывод приведён дословно,
**And** grep-границы: `heroui-native` только в `shared/ui`; hex только в токенах; `StyleSheet.create` только в `shared/ui`; `shared/lib` в `src/pages` — 0; сеть в `src/pages`/`src/entities` — 0,
**And** `git status --porcelain` пустой, каждая стори закоммичена с её id (`feat(E2-S<n>): …`).

**AC8 — запрещённый объём**
**Given** границы эпика,
**When** проверяю дерево,
**Then** grep подтверждает отсутствие: таблицы `yjs_updates` в миграциях, каталога `src/protocol/`, `sync/push`/`sync/pull`, `outbox`, `WebSocket`, `useQuery`/`axios`, `react-native-get-random-values`, пустых `widgets`,
**And** список зависимостей вырос ровно на `expo-secure-store` 58.0.2, `yjs` 13.6.33, `lib0` 0.2.120 (точные пины без `^`/`~`), иных новых пакетов нет.

**AC9 — отчёт**
**Given** закрытие эпика,
**When** собираю артефакты,
**Then** создан `_bmad-output/implementation-artifacts/epic-2-final-report.md`: таблица стори и коммитов, что проверено и чем, числа, отклонения с причиной, открытые вопросы, staging email **без пароля**,
**And** отдельным разделом перечислено, что сознательно не вошло и почему (realtime, тикеты, `protocol/`, редактор, outbox, sync, удаление, checklist, расписание, приглашения, поиск, вложения, push, TanStack Query, Sentry, E2EE).

**AC10 — воспроизводимость**
**Given** release-сборка из закоммиченного дерева,
**When** повторяю приёмку с чистой установки на эмуляторе (x86_64, `adb`),
**Then** сценарии AC1–AC4 воспроизводятся по записанным командам с первого раза, номер коммита указан в отчёте,
**And** сборка выполнена командой `.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` из `android/`, установка — `adb install -r`.

## Файлы/пути

- `_bmad-output/implementation-artifacts/epic-2-final-report.md`
- `_bmad-output/implementation-artifacts/measurements.md` (сводка S2.5/S2.6/S2.7)
- `_bmad-output/implementation-artifacts/evidence/E2-S8-*.png`
- `_bmad-output/implementation-artifacts/deferred-work.md` (если найдены дефекты вне объёма)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

```powershell
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'heroui-native'      # только src/shared/ui
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'StyleSheet\.create' # только src/shared/ui
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'       # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'yjs_updates'                  # миграции — пусто
git status --porcelain
```

Staging (только `HttpClient`, `TryAddWithoutValidation`): `GET /v1/me` без токена → `401`; `GET /v1/notes/{unknown}/content` → `404`; `GET /notes/{seeded}/content` с ETag в strong/weak/устаревшей форме → `304`/`304`/`200`.

Устройство:

```powershell
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb shell cmd connectivity airplane-mode enable
adb shell cmd connectivity airplane-mode disable
```

## Вне объёма

Новые функции, рефакторинг Epic 1, изменение контракта и backend, починка найденных дефектов «по ходу» без записи (дефект → правка в своей стори или `deferred-work.md`), пуш в remote, релиз в стор.

## Ссылки на AD

- AD-15 — проверяется, что клиент по-прежнему пинится на релиз 1.1.0.
- AD-24 — офлайн-список отрисовывается из БД без сети.
- AD-36, AD-37 — матрица сессии и отсутствие автоматического logout.
- AD-38 — матрица типизированных ошибок и `Unsupported`.
- AD-44 — conformance: доступные фикстуры контракта исполняются в CI.
- AD-45 — release x86_64 из закоммиченного дерева, staging-конфиг build-time.
- AD-54, AD-55 — числа prefetch, `304`, бюджета и вытеснения.

## Задачи (чеклист)

- [x] Пройти AC1–AC6 на staging и эмуляторе, записывая команды и результат по ходу.
- [x] Собрать `measurements.md` (§ S2.5/S2.6/S2.7) и сверить, что каждое число получено прогоном.
- [x] Прогнать гейты и grep-границы, вставить дословный вывод в отчёт.
- [x] Проверить запрещённый объём (AC8) и пины зависимостей.
- [x] Написать `epic-2-final-report.md` (стори, коммиты, проверки, числа, отклонения, вопросы, email без пароля).
- [x] Убедиться в чистоте дерева и наличии коммитов `feat(E2-S1…S8)`; коммит приёмки — `chore(E2-S8): …` или `docs(E2-S8): …` по факту изменений.

## Отчёт по сборке

Приёмка выполнена автономно (пользователя в сессии нет). Скилл `bmad-build` загружен; маршрут
`step-02-plan`/`step-03-implement` не применялся сознательно: предмет стори — приёмка без правок
кода, а обязательные checkpoint'ы скилла требуют человека. Это отклонение маршрута, не объёма:
все AC, файлы и «вне объёма» взяты из этой стори и PRD §7. Код не менялся; изменены только
`_bmad-output/` (отчёт, замеры, скриншоты, эта стори, `deferred-work.md`).

- **HEAD на приёмке:** `59d6b011ffeef3efa36d2615548bdf413c171d09` (`feat(E2-S7)`), дерево чистое
  (кроме неотслеживаемого скриншота оркестратора).
- **Стенд:** staging `…/v1`; `emulator-5554` (Pixel_9, Android 17/API 37, x86_64, 4 ГБ RAM);
  release-APK x86_64 из закоммиченного дерева; телефон заказчика `39b58b73` не использовался.
- **Итоговый отчёт:** [`epic-2-final-report.md`](../../epic-2-final-report.md).

### Задачи по AC

| AC | Результат | Чем доказано (с числами) |
| --- | --- | --- |
| AC1 | выполнен | Чистая установка (`uninstall`+`install` → `Success`) → регистрация через форму (`sign-in-register`) → ровно один `PERSONAL` (API: `01M77VA7J915M9ZVYYHYK2ED6A`) → 25 прогонов backend-скрипта (`HITL PASS` 25/25) → «Всего: 25», 25 уникальных id, все `TEXT`; `adb install -r` → сессия и 25 строк на месте. Приёмочный аккаунт `.env` (25 заметок, `01M75ZGGNQ9419TA45QD8SFEFF`) — для staging-проб и второго аккаунта |
| AC2 | выполнен | Устройство: 1-й проход `window=21 … applied=21 bytes=1762` + `window=23 … applied=2 bytes=168` → заголовки `staging hitl`; 2-й холодный старт `notModified=23 applied=0 bytes=0`. Staging `HttpClient`: strong → `304` (0 байт), `W/…` → `304`, устаревший → `200` (237 байт), `*` → `304`, без кавычек → `200`. Зафиксировано: `curl.exe` с тем же ETag даёт ложный `200` (шлёт `If-None-Match: ncb1.…` без кавычек), `HttpClient` — `304`. Vitest: `conditional`-матрица 8 строк (`fixtures.test.ts`, `bootstrap.test.ts`) |
| AC3 | выполнен | Авиарежим + `force-stop` + старт: «Всего: 25», заголовки из SQLite, баннер «Нет связи — доступно только прочитанное», `sign-in-screen` нет; logcat за старт — только `Running "main"`, ни одного `[content] prefetch` (в `DEGRADED` prefetch выключен). Сеть назад → баннер исчез, `notModified=22 applied=0`. `(?<![A-Za-z])fetch\(` в `pages`+`entities` — 0 |
| AC4 | выполнен (способ по пунктам) | (а) авиарежим → `DEGRADED`, 25 строк, тесты `controller.test.ts`; (в) logout → подтверждение → экран входа, отмена состояние не меняет, холодный старт без сети после logout — снова вход (wipe); (г) offline-старт → `DEGRADED`, не logout; тест «wipes notes, snapshots and sync_state in one transaction». (б) `REJECTED` — **на устройстве не воспроизведён** (см. «Отклонения» п. 2), подтверждён `machine.test.ts`/`controller.test.ts` + staging `409 TOKEN_REUSE_DETECTED` |
| AC5 | выполнен | `measurements.md` § S2.5/S2.6/S2.7 (были) + § **S2.8** (новый): холодный старт n=6 — медиана **915 мс**, p90 1276 мс (первый запуск после установки 4539 мс отброшен); prefetch — окно **23 из 25**, `maxInFlight=2`, 23 × `200`, **1930 байт**, 23 снапшота, 0.0029 % бюджета; повтор — **23 из 23 `304`**, 0 байт; вытеснение в тесте — 102 400 048 → 67 072 048 байт, 345 заметок, 14/14 защищённых. У каждого числа — команда/тест |
| AC6 | выполнен | Тесты: `errors.test.ts` (32), `retry.test.ts` (6: full jitter, `Retry-After`, только GET), `client.test.ts` (25: 404 без повтора, 503 до 3 попыток, `onUnauthorized` ровно один раз, второй `401` терминален), `bootstrap.test.ts` (404/409 → `unavailable`, снапшот не пишется). Живая проба: `GET /notes/{unknown}/content` → `404 application/problem+json`, `code=NOT_FOUND` |
| AC7 | выполнен | `tsc`/`oxlint`/`steiger ./src`/`vitest run`/`npm run ci` — код 0 (`49` файлов, `577` тестов); `heroui-native` вне `shared/ui` — 0; `StyleSheet.create` — 0; hex вне `tokens` — 0; `shared/lib` в `pages` — 0; сеть в `pages`/`entities` — 0 (`( ?<!…)fetch\(`), `axios`/`NetInfo` — 0; `git status --porcelain` — только PNG оркестратора; все стори закоммичены (`feat(E2-S1…S7)`) |
| AC8 | выполнен | `src/protocol` — нет; `widgets` — нет; `WebSocket` — 0; `useQuery`/`axios` — 0; `sync/push`/`sync/pull` — только комментарий; `outbox` — только условная проверка в `budget/candidates.ts` + таблица теста; `react-native-get-random-values` — только комментарий; `yjs_updates` в миграциях — **0** (в `src` — 32 совпадения, это условная проверка AD-29 и тесты). `package.json` против `8659389`: ровно `expo-secure-store@58.0.2`, `yjs@13.6.33`, `lib0@0.2.120` точными пинами |
| AC9 | выполнен | [`epic-2-final-report.md`](../../epic-2-final-report.md): таблица стори→коммит→проверки→гейты, числа, отклонения, открытые вопросы, email без пароля, раздел «что сознательно не вошло», коммиты и HEAD |
| AC10 | выполнен | APK собран `.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` из `android/` → `BUILD SUCCESSFUL` (код 0, 567 задач: 21 executed, 546 up-to-date — исходники после коммита не менялись); установка `adb install -r`; сценарии AC1–AC4 воспроизведены по записанным командам; коммит указан в отчёте |

### Проверено с кодами возврата

```text
npx tsc --noEmit                                    -> 0
npx oxlint                                          -> 0 (0 warnings, 0 errors, 180 файлов, 97 правил)
npx steiger ./src                                   -> 0 (No problems found!)
npx vitest run                                      -> 0 (49 файлов, 577 тестов)
npm run ci                                          -> 0
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 -> 0 (BUILD SUCCESSFUL in 23s)
adb uninstall com.sasaafanasienka.notespacesapp     -> 0 (Success)
adb install -r …\app-release.apk                    -> 0 (Success)
adb shell am start -W …                             -> 0 (Status: ok)
```

### Сценарий на устройстве (сводка)

| # | Действие | Результат |
| --- | --- | --- |
| 1 | `uninstall` + `install` + старт | экран входа (`sign-in-screen`), загрузка `TotalTime: 4539` (первый запуск, отброшен) |
| 2 | Регистрация через форму | список «Всего: 0», один `PERSONAL` (проверено API) |
| 3 | 25× seeding backend-скриптом (534 с) | API: 25 `TEXT`, 25 уникальных id |
| 4 | Холодный старт | «Всего: 25», заголовки `staging hitl`, `applied=21+2`, `bytes=1930`, `snapshots=23` |
| 5 | Повторный холодный старт | `notModified=23 applied=0 bytes=0` — `304` без применения |
| 6 | Авиарежим + `force-stop` + старт | 25 строк и заголовки из SQLite, баннер `DEGRADED`, входа нет, 0 сетевых строк в logcat |
| 7 | Авиарежим выключен | баннер исчез (`AUTHENTICATED`), prefetch `notModified=22` |
| 8 | «Выйти» → «Отмена» | состояние не изменилось |
| 9 | «Выйти» → «Выйти» | экран входа; холодный старт без сети — снова вход (wipe) |
| 10 | Вход тем же аккаунтом в том же процессе | 25 строк (дефект не проявляется) |
| 11 | `adb install -r` + старт | сессия восстановлена, 25 строк |
| 12 | Logout → вход **другим** аккаунтом в том же процессе | **0 строк + `NOT_FOUND (HTTP 404)`**, повтор не помогает; после перезапуска — 25 (дефект, ниже; исправлен пост-фиксом E2-S3) |
| 13 | Холодный старт ×7 (первый отброшен) | медиана 915 мс, p90 1276 мс |

### Найденный дефект (записан на приёмке, исправлен пост-фиксом)

**Смена аккаунта в одном процессе ломает список до перезапуска (AD-37).** Три воспроизведения
2026-11-12: после logout вход другим аккаунтом даёт «Всего: 0» и «Не удалось обновить заметки:
Request failed: NOT_FOUND (HTTP 404)», повтор не помогает, после `force-stop` — 25 строк.
Сервер ни при чём: под каждым аккаунтом `GET /workspaces` → 1 `PERSONAL`,
`GET /workspaces/{свой}/notes` → `200`; 404 приходит на чужой workspace id. Гипотеза:
синглтон `getProjectionRefresher` хранит `workspaceId`, а сброс
(`useActiveWorkspace.ts:108`) выполняется эффектом смонтированного экрана и не срабатывает на
`LOGGED_OUT`, когда список уже размонтирован gate'ом; следующий вход видит `workspaceId != null`
и пропускает `GET /workspaces`. Утечки данных нет (0 строк, сервер 404), но AD-37 нарушен.
Скриншот: `evidence/E2-S8-account-switch-404.png`; запись в `deferred-work.md`; предложенная
правка — в отчёте эпика, § 7.1.

**Исправлено** пост-фиксом `fix(E2-S3): reset projection state on logout and account switch`
(состояние проекции скоупится поколением сессии; сброс — в движке и в наблюдателе уровня
приложения). Проверка на устройстве и тесты — в отчёте E2-S3, раздел «Пост-фикс приёмки: смена
аккаунта»; в отчёте эпика § 7.1 переведён в «исправлено».

### Отклонения

1. **Маршрут `bmad-build` (шаги 2–3) не выполнялся** — приёмка без правок кода и без пользователя
   для checkpoint'ов (см. выше). Объём AC не менялся.
2. **`REJECTED` на устройстве не воспроизведён.** `adb root` → `adbd cannot run as root in
   production builds`; `/data/data/…` для shell — `Permission denied`, APK release не debuggable;
   токены только в SecureStore (Keystore) и не логируются (AD-39), а refresh-семейства независимы
   по login-сессиям (эксперимент: replay старого токена → `409`, вторая сессия продолжает
   работать `200`) — replay на отдельной HTTP-сессии не отзывает семейство устройства. Дефектом
   продукта это не является; нужен debug-хук или контрактный способ отзыва.
3. **Приёмочный аккаунт на устройстве — новый, зарегистрированный через форму** (AC1 требует
   регистрацию), 25 заметок получены разрешённым seeding'ом (PRD §6). Аккаунт из `.env.local` с
   готовыми 25 заметками использован для staging-проб.
4. **`yjs_updates` в `src`** — 32 совпадения (условная проверка `acked`/`quarantined` через
   `sqlite_master` и таблицы тестов). AC8 требует отсутствия в **миграциях** — там 0.
5. **Скриншотов 4** (`E2-S8-*`): список 25, офлайн-`DEGRADED`, вход после logout, репродукция
   дефекта; остальные экраны уже покрыты `E2-S2…S7`.

### Открытые вопросы

1. Куда переносить сброс workspace при смене пользователя (сессия/epoch, gate или сам движок) —
   нужна отдельная стори + регрессионный тест «logout → login другим аккаунтом в одном процессе».
2. Как проверять `REJECTED` на устройстве (debug-хук или контрактный отзыв семейства).
3. Когда показывать `unavailable`-строку на устройстве (синтетическое вытеснение/`404`) —
   остаётся в `deferred-work.md` из E2-S7.
4. `count` в контракте отсутствует: «count совпадает» — это счётчик локальной проекции.
5. Разброс замерных чисел (частота 3.81→3.93, вытеснение 38→85–89 мс) — I/O стенда, числа
   S2.5/S2.6 не переписаны, повторный прогон опубликован в S2.8.

### Артефакты и коммит

- `_bmad-output/implementation-artifacts/epic-2-final-report.md`
- `_bmad-output/implementation-artifacts/measurements.md` (§ S2.8)
- `_bmad-output/implementation-artifacts/evidence/E2-S8-notes-list-25.png`,
  `E2-S8-offline-degraded.png`, `E2-S8-sign-in-after-logout.png`,
  `E2-S8-account-switch-404.png`
- `_bmad-output/implementation-artifacts/deferred-work.md` (дефект 7.1)
- Коммит: `docs(E2-S8): epic 2 acceptance and final report`
