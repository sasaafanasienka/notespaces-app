---
story: E2-S8
epic: 2
title: "Приёмка Epic 2 — сквозные сценарии staging и эмулятора, матрица ошибок и сессии, границы, сводные числа, финальный отчёт"
status: drafted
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

- [ ] Пройти AC1–AC6 на staging и эмуляторе, записывая команды и результат по ходу.
- [ ] Собрать `measurements.md` (§ S2.5/S2.6/S2.7) и сверить, что каждое число получено прогоном.
- [ ] Прогнать гейты и grep-границы, вставить дословный вывод в отчёт.
- [ ] Проверить запрещённый объём (AC8) и пины зависимостей.
- [ ] Написать `epic-2-final-report.md` (стори, коммиты, проверки, числа, отклонения, вопросы, email без пароля).
- [ ] Убедиться в чистоте дерева и наличии коммитов `feat(E2-S1…S8)`; коммит приёмки — `chore(E2-S8): …` или `docs(E2-S8): …` по факту изменений.
