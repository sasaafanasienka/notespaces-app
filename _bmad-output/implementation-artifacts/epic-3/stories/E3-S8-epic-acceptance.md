---
story: E3-S8
epic: 3
title: "Приёмка эпика — live-update вторым клиентом ≤5 с, разрыв и восстановление, 4001 на staging, unavailable на устройстве, финальный отчёт"
status: ready-for-dev
baseline_commit: 7a03169
depends_on: [E3-S1, E3-S2, E3-S3, E3-S4, E3-S5, E3-S6, E3-S7]
ad: [AD-6, AD-15, AD-33, AD-34, AD-35, AD-39, AD-44, AD-45, AD-50, AD-55]
requirements: [FR3, FR6, FR9, FR12, FR13, FR14, NFR1, NFR2, NFR3, NFR5, NFR6, NFR7, AR11, AR12]
---

# E3-S8 — Приёмка эпика

## Цель

Доказать на staging и на устройстве то, что эпик обещает пользователю: второй клиент меняет заголовок
открытой заметки — и он появляется за секунды; авиарежим не теряет ни контент, ни tail, а после возврата
сети сокет поднимается с новым тикетом; `4001` воспроизводится и даёт ровно один повтор; кодек проходит
round-trip с настоящим сервером; `unavailable` проверен достижимым сценарием; все гейты, границы и
зависимости — 0; отчёт и числа на месте.

## User story

Как владелец продукта, я хочу видеть доказательства на реальном стенде и на устройстве, а не только зелёные
юнит-тесты, чтобы принять эпик, зная точные числа и границы.

## Acceptance Criteria

**AC1**
**Given** staging (аккаунт `notespaces.e2e.20261111215646@example.com`, workspace `01M75ZGGNQ9419TA45QD8SFEFF`,
25 `TEXT`-заметок) и release-сборку x86_64 на `emulator-5554`,
**When** на устройстве открыта заметка, а второй клиент (`scripts/realtime-live-update.mts`, **тот же** кодек
`src/protocol/`) выполняет login → ticket → WS → sync-step-1 → update, меняющий `title`,
**Then** на устройстве заголовок (и, если апдейт затрагивает тело, текст) меняется **без перезапуска**,
цель — ≤ 5000 мс от отправки апдейта до появления на экране, n ≥ 5, публикуется медиана и p90,
**And** способ запуска зафиксирован и не требует новых зависимостей: скрипт — `scripts/realtime-live-update.mts`
(расширение `.mts` **не** попадает под `tsconfig.include: ["**/*.ts", "**/*.tsx"]`, поэтому
`allowImportingTsExtensions` не нужен), импортирует `../src/protocol/index.ts` явно с расширением, запускается
`node --experimental-strip-types scripts/realtime-live-update.mts --note <noteId> --title "<text>"` на Node
22.23.4, в конце вызывает `process.exit(0)` (иначе `Awareness`-интервал и сокет держат процесс), не входит в
`vitest`/CI и не печатает тикет,
**And** если `.mts`-вариант окажется неприменим, используется `.ts` с `allowImportingTsExtensions: true` и
обоснованием в отчёте; сам скрипт и его запуск фиксируются командой, выводом и кодом возврата,
**And** в отчёте — наблюдаемая задержка по каждому прогону и медиана.

**AC2**
**Given** открытую заметку и `connected`,
**When** включаю авиарежим (`adb shell cmd connectivity airplane-mode enable`),
**Then** индикатор переходит в `reconnecting`, затем `offline`; показанный контент остаётся; локальный tail не
теряется (число строк `yjs_updates` не уменьшилось, `acked = 0` сохранены), ни одна строка не удалена,
**And** в логах видно задержки backoff в диапазоне 250–30000 мс с full jitter (значения — только числа),
**And** при возврате сети (`airplane-mode disable`) запрашивается **новый** тикет (число POST растёт ровно на
попытку), отправляется sync-step-1, состояние сходится со вторым клиентом (заголовок и тело совпадают),
индикатор возвращается в `connected`.

**AC3**
**Given** staging и один тикет,
**When** выполняю два upgrade'а с одним и тем же тикетом,
**Then** второй получает `4001`, и клиент делает **ровно один** повтор с новым тикетом; второй `4001` не
повторяется,
**And** `1013`/`1008` пробуются, если достижимы без разрушительных действий (нагрузка/удаление заметки);
если недостижимы — это фиксируется фактом с причиной, а не имитацией; таблица кодов из S7 остаётся
доказательством остальных строк.

**AC4**
**Given** round-trip кодека (PRD §7 AC9),
**When** второй клиент и приложение обмениваются кадрами через staging,
**Then** три контрактных hex-вектора воспроизводятся байт-в-байт, собственные golden-векторы sync/awareness
совпадают с закоммиченными, а живой обмен принимается сервером (sync-step-1 → step-2/update → живые апдейты
доходят),
**And** в `src/protocol` нет импортов `react`/`react-native`/`expo` (grep 0).

**AC5**
**Given** `unavailable` на устройстве (дефект Epic 2, 7.2) и семантику из S6 AC2/AC9 (`unavailable` =
терминальный `404`/`409`/схема или `EVICTED`; офлайн без контента — `error` с повтором),
**When** выполняю сценарии S6 AC9,
**Then** результат фиксируется: `unavailable` — либо через вытеснение на малом `contentBudgetBytes` (`EVICTED`,
локальная правка конфига без коммита) с `note-view-unavailable` + `note-row-content-unavailable`, подтверждёнными
`uiautomator dump` и скриншотом, либо — с причиной, почему сценарий недостижим на стенде, и записью в
`deferred-work.md`,
**And** отдельно фиксируется офлайн-сценарий: «нет контента + авиарежим» даёт `note-view-error` с повтором (а
не `unavailable`), и после возврата сети повтор загружает контент,
**And** формулировка «проверено тестами» вместо устройства не используется.

**AC6**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0 (`tsc`, `oxlint`, `steiger ./src`, `vitest run`), release-сборка x86_64 — код 0,
`adb install -r` — `Success`,
**And** grep-AC все 0/ожидаемые: `heroui-native` только `src/shared/ui`; hex только токены;
`StyleSheet.create` только `src/shared/ui`; `shared/lib` в `src/pages` — 0; `fetch(` в `src/pages`/
`src/entities` — 0; `new WebSocket` только `src/shared/lib/realtime` (+ тесты); `react-native-webview`,
`TextInput`, `contentEditable` в заметке — 0; `yjs_updates` в миграциях — только `0003_yjs_updates.ts`;
`src/protocol` без RN/Expo,
**And** `contracts/` не изменён (`git status contracts/` пусто, `contractPin.test.ts` зелёный),
дерево чистое (кроме заведомо неотслеживаемых артефактов, если такие есть, — они названы в отчёте).

**AC7**
**Given** зависимости (PRD §5),
**When** смотрю дифф от baseline `7a03169`,
**Then** `git diff 7a03169 -- package.json` содержит **ровно одну** новую запись `y-protocols: 1.0.7`;
`yjs`/`lib0` не менялись; нет `y-websocket`, `isomorphic-ws`, `ws`, `uuid`, YAML-парсера, TanStack Query,
Sentry,
**And** `npm ls yjs lib0 y-protocols` даёт по одной версии каждого пакета без дублей (вторая копия `yjs`
ломает state vector).

**AC8**
**Given** числа эпика,
**When** публикую замеры,
**Then** `measurements.md` содержит раздел S3.4 (сводка приёмки): live-update (все прогоны, медиана, p90),
переходы индикатора при разрыве и восстановлении, задержки backoff, число тикетов на попытки, `4001`-повтор,
число кадров/апдейтов за сценарий, размер снапшота после компакции,
**And** числа § S3.1–S3.3 (из S6, S7, S5) не переписаны, а сведены; расхождения объяснены, а не «поправлены».

**AC9**
**Given** итог эпика,
**When** пишу отчёт,
**Then** создан `_bmad-output/implementation-artifacts/epic-3-final-report.md`: стори и коммиты, матрица
«AC PRD §7 → результат → чем доказано», числа со ссылками на разделы `measurements.md`, отклонения от плана,
открытые вопросы, staging email **без пароля и без тикета**, раздел «что сознательно не вошло»,
**And** каждая стори закоммичена с id (`feat(E3-S<n>): …`), приёмка — отдельным коммитом `docs(E3-S8): …`,
**And** в отчёте отдельным пунктом — статус `unavailable` (AC5), статус `1013`/`1008` (AC3), интервал `PING`
(клиентское решение 25 000 мс) и Q-4.

## Файлы/пути

- `scripts/realtime-live-update.mts` — второй клиент (login → ticket → WS → sync-step-1 → update, меняющий
  `title`), использует `src/protocol` через `../src/protocol/index.ts`; тикет не печатает; в конце
  `process.exit(0)`; в `tsconfig.include` (`**/*.ts`, `**/*.tsx`) не попадает, в `vitest`/CI не входит
- `src/test/live/` — при необходимости вспомогательные модули скрипта (тоже без сети в CI)
- `_bmad-output/implementation-artifacts/epic-3-final-report.md` — итоговый отчёт приёмки
- `_bmad-output/implementation-artifacts/epic-3/stories/E3-S8-epic-acceptance.md` — этот файл (раздел «Отчёт по
  сборке» заполняется по итогам)
- `_bmad-output/implementation-artifacts/measurements.md` — раздел S3.4
- `_bmad-output/implementation-artifacts/evidence/E3-S8-*.png` — скриншоты (live-update, разрыв, `4001`,
  `unavailable`, если достижим)
- `_bmad-output/implementation-artifacts/deferred-work.md` — только если `unavailable` не подтверждён

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Staging (только `HttpClient`/`System.Net.Http` для REST; тикет не печатать):

```powershell
# 1) login -> access
# 2) POST /v1/notes/{noteId}/realtime-ticket -> 201 (длина/паттерн, без значения)
# 3) два upgrade'а одним тикетом -> второй 4001 -> ровно один повтор с новым тикетом
# 4) live-update: скрипт меняет title, на устройстве замеряется задержка
node --experimental-strip-types scripts/realtime-live-update.mts --note <noteId> --title "E3 live <ms>"
# .mts не попадает под tsconfig.include **/*.ts → allowImportingTsExtensions не нужен;
# скрипт завершает себя process.exit(0), иначе Awareness-интервал/сокет держат процесс
```

Устройство:

```powershell
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
adb -s emulator-5554 install -r app\build\outputs\apk\release\app-release.apk
adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb -s emulator-5554 logcat -c
adb -s emulator-5554 logcat -d -s ReactNativeJS:V | Select-String 'realtime'
adb -s emulator-5554 shell cmd connectivity airplane-mode enable
adb -s emulator-5554 shell cmd connectivity airplane-mode disable
cmd /c "adb exec-out screencap -p > %TEMP%\E3-S8-live.png"
```

Гейты и границы (сводно):

```powershell
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'heroui-native|StyleSheet\.create'
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'new WebSocket'
git status --porcelain; git status --porcelain contracts; git diff 7a03169 -- package.json
npm ls yjs lib0 y-protocols
```

## Вне объёма

Изменение кода «по ходу приёмки» (находка → отчёт → отдельный коммит/пост-фикс), любые новые фичи, редактор,
ввод, awareness-UI, outbox, `sync/*`, checklist, расписание, shared workspace, поиск, вложения, push,
TanStack Query, Sentry, E2EE, изменение `contracts/`, релиз в стор, пуш в remote.

## Ссылки на AD

- AD-6 — тикет 43 символа, ≤60 с, одноразовый; `4001` — штатный сценарий, а не баг.
- AD-15 — приёмка идёт против закреплённого релиза контракта; фикстуры и `sync-core.json` — часть доказательства.
- AD-33 — один сокет, тикет на upgrade, назначенные коды закрытия; всё проверяется на staging и таблицей.
- AD-34 — компакция только по DV; числа до/после — в `measurements.md`.
- AD-35 — карантин generation подтверждён тестом; на staging генерация меняется только delete/restore (вне эпика).
- AD-39 — в логах и отчёте нет тикетов, токенов и контента заметок.
- AD-44 — conformance и convergence в CI; приёмка не заменяет их, а дополняет.
- AD-45 — сборка x86_64 из этого дерева, среда закреплена, `websocketUrl` из ответа используется.
- AD-50 — границы слоёв проверяются grep-AC, а не глазами.
- AD-55 — открытая заметка защищена от вытеснения; состояние «контент не загружен» показано или записано.

## Задачи (чеклист)

- [ ] `scripts/realtime-live-update.mts`: login → ticket → WS → sync-step-1 → update `title`; импорт
  `../src/protocol/index.ts`; `process.exit(0)`; тикет не печатает; команда запуска и код возврата зафиксированы.
- [ ] Live-update на устройстве: n ≥ 5, задержка ≤ 5000 мс (медиана, p90), скриншот.
- [ ] Разрыв: авиарежим → `reconnecting`/`offline`, tail цел; сеть назад → новый тикет, sync-step-1, сходимость.
- [ ] `4001` на staging: два upgrade'а одним тикетом → ровно один повтор; `1013`/`1008` — попытка или причина.
- [ ] Round-trip кодека со staging + grep «нет RN/Expo в `src/protocol`».
- [ ] Офлайн + отсутствующий контент → `note-view-error` с повтором (а не `unavailable`); `unavailable` —
  через вытеснение на малом бюджете (`EVICTED`) либо причина + `deferred-work.md`.
- [ ] Гейты 0, release-сборка 0, `install -r` Success, grep-AC, `contracts/` чист, дерево чистое.
- [ ] Дифф зависимостей: ровно `y-protocols 1.0.7`; `npm ls` без дублей.
- [ ] `measurements.md` § S3.4 (сводка) + `epic-3-final-report.md` (матрица AC, числа, отклонения, открытые
  вопросы, email без пароля и тикета).
- [ ] Коммит `docs(E3-S8): …`; отчёт по стори заполнен.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: таблица live-update (прогон → задержка), наблюдаемые переходы
индикатора и задержки backoff, результат `4001` (коды закрытия, число повторов, число тикетов), статус
`unavailable`, вывод гейтов с кодами возврата, вывод `npm ls`, дифф `package.json`, отклонения от плана,
открытые вопросы, staging email без пароля и без тикета.
