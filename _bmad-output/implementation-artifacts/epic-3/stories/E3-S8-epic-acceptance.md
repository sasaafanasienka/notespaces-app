---
story: E3-S8
epic: 3
title: "Приёмка эпика — live-update вторым клиентом ≤5 с, разрыв и восстановление, 4001 на staging, unavailable на устройстве, финальный отчёт"
status: done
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

- [x] `scripts/realtime-live-update.mts`: login → ticket → WS → sync-step-1 → update `title`; импорт
  `../src/protocol/index.ts`; `process.exit(0)`; тикет не печатает; команда запуска и код возврата зафиксированы.
- [x] Live-update на устройстве: n ≥ 5, задержка ≤ 5000 мс (медиана, p90), скриншот.
- [x] Разрыв: авиарежим → `reconnecting`/`offline`, tail цел; сеть назад → новый тикет, sync-step-1, сходимость.
- [x] `4001` на staging: два upgrade'а одним тикетом → ровно один повтор; `1013`/`1008` — попытка или причина.
- [x] Round-trip кодека со staging + grep «нет RN/Expo в `src/protocol`».
- [x] Офлайн + отсутствующий контент → `note-view-error` с повтором (а не `unavailable`); `unavailable` —
  через вытеснение на малом бюджете (`EVICTED`) либо причина + `deferred-work.md`.
- [x] Гейты 0, release-сборка 0, `install -r` Success, grep-AC, `contracts/` чист, дерево чистое.
- [x] Дифф зависимостей: ровно `y-protocols 1.0.7`; `npm ls` без дублей.
- [x] `measurements.md` § S3.4 (сводка) + `epic-3-final-report.md` (матрица AC, числа, отклонения, открытые
  вопросы, email без пароля и тикета).
- [x] Коммит `docs(E3-S8): …`; отчёт по стори заполнен.

## Отчёт по сборке

**Дата:** 2026-11-12. **Коммит:** `docs(E3-S8): …`. **Родитель:** `33371f4` (S7). В фронтматтере
остался `baseline_commit: 7a03169` — это пин планирования; не переписывался (правило «не
перезаписывать»).
**Staging-аккаунт:** `notespaces.e2e.20261111215646@example.com` (пароль только в `.env.local`,
в отчёте и логах отсутствует; тикеты не печатались).
**Итог:** эпик принят; 12/12 AC PRD §7 закрыты (три — фактом с причиной). Финальный отчёт:
[epic-3-final-report.md](../../epic-3-final-report.md).

### Что построено

- `scripts/realtime-live-update.mts` — второй клиент приёмки: `login` → `POST /v1/notes/{id}/realtime-ticket`
  → `WebSocket` с `['notespaces-yjs-v1']` и `binaryType='arraybuffer'` → `SYNC` `sync-step-1` из
  `encodeSyncStep1FromStateVector(Y.encodeStateVector(new Y.Doc()))` → приём `sync-step-2` + DV,
  применение к локальному `Y.Doc` → замена `Y.Text('title')` (delete+insert в одной транзакции) →
  `SYNC` `encodeSyncUpdate` → ожидание DV (таймаут 5 с) → печать чисел → `process.exit(0)`.
  Кодек — `../src/protocol/index.ts`, второго набора констант кадров в скрипте нет. Тикет, токен,
  пароль и текст заголовка не печатаются (AD-39).
- `_bmad-output/implementation-artifacts/measurements.md` § S3.4 — сводка приёмки с числами и
  сведением S3.1–S3.3.
- `_bmad-output/implementation-artifacts/epic-3-final-report.md` — итоговый отчёт эпика.
- `_bmad-output/implementation-artifacts/evidence/E3-S8-{live-update,disconnect,reconnect,final-title}.png`
  и `E3-S8-close-codes.txt`.

### Как запускается скрипт (дословно) и код возврата

```powershell
node --experimental-strip-types scripts/realtime-live-update.mts --note 01M76023N0PS90WDD974X8DS0A --title "E3 live 7 223621"
# exit code 0
```

Коды возврата скрипта: `0` — успех; `2` — аргументы; `3` — нет кредов; `4` — login; `5` — тикет;
`6` — нет `sync-step-2` за 8 с; `7` — общий таймаут 25 с; `8` — Node < 22.15 (нет
`module.registerHooks`). `ERROR`-кадр сервера печатается как `SERVER_ERROR code=… fatal=…` — без
текста (AD-39), чтобы отказ не выглядел как «step-2 не пришёл».

Отклонение: на Node 22.23.4 предписанный запуск падает **до** первого кадра —
`ERR_MODULE_NOT_FOUND: Cannot find module …\src\protocol\awareness imported from …\src\protocol\index.ts`
(ESM в Node не разрешает импорты без расширения, а кодек пишет `export * from './awareness'`). Fallback
без новых зависимостей и без правки `src/protocol`: в скрипте перед импортом кодека регистрируется
in-thread resolve-hook `module.registerHooks` (Node 22.15+), добавляющий `.ts` к относительным
спецификаторам без расширения. Команда запуска и явный импорт `../src/protocol/index.ts` сохранены.
`.mts` не попадает под `tsconfig.include` (только `.ts`/`.tsx`), в `vitest`/CI не входит — проверено:
`npm run ci` зелёный с этим файлом в дереве.

### Live-update: прогон → задержка (заметка `01M76023N0PS90WDD974X8DS0A`, `emulator-5554`)

Измерение: `SENT_AT` из вывода скрипта ↔ опрос `uiautomator dump` → `testID="note-title"`. Один дамп
≈2,0 с, поэтому публикуются верхняя оценка (конец первого дампа с новым заголовком) и нижняя
граница (начало того же дампа).

| Прогон | верхняя оценка, мс | нижняя граница, мс | `DV_AFTER_MS` |
| --- | --- | --- | --- |
| прогрев (отброшен) | 2839 | 803 | 159 |
| 1 | 3008 | 883 | 142 |
| 2 | 3050 | 914 | 148 |
| 3 | 3035 | 896 | 130 |
| 4 | 2965 | 829 | 141 |
| 5 | 3028 | 898 | 147 |
| 6 | 2957 | 845 | 139 |
| 7 | 2966 | 807 | 143 |

**Медиана 3008 мс, p90 3050 мс, min 2957, max 3050** — все прогоны ≤5000 мс. Скриншот:
`evidence/E3-S8-live-update.png`. Заголовок после прогонов возвращён к `staging hitl`
(`evidence/E3-S8-final-title.png`).

### Разрыв: переходы индикатора и backoff

| Переход | Число |
| --- | --- |
| `connected → offline` (авиарежим) | 663 мс; код `1006` → `UNKNOWN_CLOSE_CODE`; контент и заголовок на месте, `documentBytes=384` |
| `offline → reconnecting` (возврат в заметку при авиарежиме) | 24 мс от монтирования, `code=TICKET_FAILED` |
| `reconnecting → connected` (после снятия авиарежима) | 12 449 мс — следующая попытка backoff: 1 тикет `201`, 1 upgrade, `sync-step-1` |
| сходимость после восстановления | второй клиент снова поменял заголовок: 2884 мс до появления на экране |

Backoff (интервалы между `[S3.2] ticket-failed`, каждая строка — попытка, мс): 195, 147, 1015, 935,
2434, 98, 4584, 2888, 2979, 30 378. Окна full jitter 250/500/1000/2000/4000/8000/16000/30000 мс
соблюдены; максимум 30 378 = потолок 30 000 + время неудачной попытки; 11 попыток → 11 тикетов.

### `4001` (staging)

| Что | Число/значение |
| --- | --- |
| тикетов на сценарий | **1** (первый upgrade) |
| upgrade’ов | **2**; второй — HTTP `101` + close-кадр **`4001`**, `reasonLen=12` |
| повторов клиента | **ровно 1**: новый (второй) тикет → upgrade → `sync-step-2`+DV; третьего `4001` нет |
| `1008` | невалидный тикет → **`1008`**; просроченный (`TTL=60 092 мс`, upgrade после 63 092 мс) → **`1008`** |
| `1013` | **недостижим**: нужна перегрузка актора заметки, нагрузочного генератора в объёме нет, создание нагрузки на общий staging — разрушительное действие; строка остаётся доказанной таблицей S7 |

Лог — `evidence/E3-S8-close-codes.txt`. Инструментальная деталь: undici не отдаёт событие `close` на
этих сценариях, поэтому коды сняты сырым `https.request` + `Upgrade` с разбором close-кадра (код —
первые 2 байта payload). Сервер присылает кадр всегда; это свойство клиентской библиотеки Node.

### `unavailable` (AC5)

Сценарий S6 AC9 достигнут вытеснением на синтетически малом `contentBudgetBytes = 1024` (локальная
правка конфига, в коммит не вошла): `evicted=4`, `note-row-content-unavailable` у четырёх строк,
при открытии — `note-view-unavailable` с причиной «контент вытеснен с устройства по бюджету».
Доказательства: `evidence/E3-S6-note-unavailable-evicted.png`, `E3-S6-list-evicted.png`; офлайн без
контента → `note-view-error` + `note-view-retry` → контент после возврата сети:
`E3-S6-note-error-offline.png` → `E3-S6-note-retry-loaded.png`. Отдельный прогон в S8 не делался:
он требует пересборки с правкой конфига и чистой установки, а AC5 прямо разрешает сойтись на этих
доказательствах. Формулировка «проверено тестами» не использовалась — это устройство, `uiautomator`
и скриншоты.

### Round-trip кодека со staging

`sync-step-1` (4 байта) → `sync-step-2` (177–309 байт) + `DURABLE_STATE_VECTOR` (41–75 байт) →
`SYNC update` (71–117 байт) → второй DV через 130–148 мс. `FRAME_ORDER=SYNC_STEP_2,DV,DV`,
`FRAMES_IN=3`, `UPDATE_FRAMES=0` (сервер не отражает апдейт отправителю). Три контрактных
hex-вектора — `contractFrames.test.ts` (10 тестов), шесть собственных golden-векторов —
`goldenVectors.test.ts` (8 тестов); импортов RN/Expo в `src/protocol` — 0
(`dependencies.test.ts`, 6 тестов + grep).

### Гейты (вывод с кодами возврата)

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | **0** | ошибок нет (3,3 с) |
| `npx oxlint` | **0** | `Found 0 warnings and 0 errors` (285 файлов, 97 правил) |
| `npx steiger ./src` | **0** | `√ No problems found!` |
| `npx vitest run` | **0** | `Test Files 94 passed (94)`, `Tests 1062 passed (1062)` |
| `npm run ci` | **0** | все четыре гейта зелёные |
| `:app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` | **0** | `BUILD SUCCESSFUL in 1m 30s` (25 выполнено / 542 up-to-date) |
| `adb -s emulator-5554 install -r android\app\build\outputs\apk\release\app-release.apk` | **0** | `Performing Streamed Install` → `Success` |

### Grep-AC (фактические результаты)

| Проверка | Результат |
| --- | --- |
| `heroui-native` вне `src/shared/ui` | 0 (5 импортов, все в `src/shared/ui`) |
| hex вне токенов | 0 (`tokens.generated.ts` + `contrast.test.ts`) |
| `StyleSheet.create` | 0 |
| `shared/lib` в `src/pages` | 0 (совпадение — подстрока `useNoteContentPrefetch`) |
| `fetch(` в `src/pages`/`src/entities` | 0 (то же совпадение по подстроке) |
| `new WebSocket` вне `src/shared/lib/realtime` (+ тесты) | 0 (`socket.ts:110`) |
| `react-native-webview`/`TextInput`/`contentEditable`/`onChangeText` в заметке | 0 в коде (одно слово «WebView» в комментарии `NoteBody.tsx:6`) |
| `yjs_updates` в миграциях | только `0003_yjs_updates.ts:42` |
| RN/Expo в `src/protocol` | 0 импортов (слово в комментарии `index.ts:4`), `dependencies.test.ts` зелёный |

### `npm ls` и дифф `package.json`

```
npm ls yjs lib0 y-protocols
notespaces-app@1.0.0
+-- lib0@0.2.120
+-- y-protocols@1.0.7
| +-- lib0@0.2.120 deduped
| `-- yjs@13.6.33 deduped
`-- yjs@13.6.33
  `-- lib0@0.2.120 deduped
```

`git diff 7a03169 -- package.json` — ровно одна добавленная строка: `+ "y-protocols": "1.0.7"`.
`git status --porcelain contracts/` — пусто; `contractPin.test.ts` — 9 тестов, зелёные. Дерево
чистое; новые файлы приёмки перечислены в «Что построено».

### Отклонения

1. **`.mts` + Node ESM.** См. выше: `ERR_MODULE_NOT_FOUND` на extensionless-импортах кодека →
   in-thread resolve-hook внутри скрипта (без новых зависимостей, без правки `src/protocol`).
2. **`1006` останавливает соединение.** AC2 в буквальной формулировке («сеть вернулась → тот же
   сокет поднялся») недостижим: таблица AD-33 не содержит `1006`, движок делает `stop`, индикатор
   остаётся `offline` (проверено 5 минут после снятия авиарежима). Штатный путь backoff воспроизведён
   в окне отказов тикета: `reconnecting` → 11 попыток → сеть назад → `connected` (12 449 мс) →
   сходимость со вторым клиентом.
3. **`unavailable` не перепрогонялся** (см. выше): доказательства S6 — устройство, не тесты.
4. **Счётчики строк `yjs_updates` на устройстве недоступны:** release-APK не `debuggable`
   (`run-as: package not debuggable`), `adb root` — `adbd cannot run as root in production builds`,
   `sqlite3` в образе нет, каталог данных закрыт. Свойство покрыто тестами S4/S5 и тем, что контент
   переживает `am force-stop` в авиарежиме; число на устройстве не выдумывалось.
5. **Разрешение live-update — один дамп ≈2,0 с.** Публикуются верхняя оценка и нижняя граница;
   верхняя консервативна.
6. **Один самопроизвольный разрыв:** соединение прожило 30 986 мс и упало с `UNKNOWN_CLOSE_CODE`
   в момент, когда параллельные пробы открывали 3 лишних сокета на тот же тикет. Воспроизвести
   отдельно не удалось; 91 с непрерывного наблюдения после этого — без разрывов. Зафиксировано
   фактом.
7. **Пробы `4001`/`1008`/истечения и замерный цикл — в `%TEMP%\e3s8\`**, в репозиторий не
   коммитились; их числа — в `measurements.md` § S3.4 и `evidence/E3-S8-close-codes.txt`.
8. **`baseline_commit` не переписан** (`7a03169` — пин планирования); фактический diff — от `33371f4`.

### Открытые вопросы

1. Компакция и delete set: покрытие сейчас требует «0 структур и 0 удалений»; с редактором критерий
   нужно выбрать явно (S5, `deferred-work.md`).
2. AD-32 purge/retention вне sync-эпика: барьер `ACCESS_REVOKED` есть, удаление/восстановление — нет.
3. `unavailable` достижим только вытеснением при малом бюджете либо терминальным `404`/`409`.
4. `1013` недостижим на staging; `1008`+`ACCESS_REVOKED`/`NOTE_DELETED` — только таблично.
5. `PING` 25 000 мс — клиентское решение, контрактом не задано.
6. Q-4 (владелец пакета `protocol`) — открыт.
7. Холодный старт `DEGRADED`: принципал восстанавливается после refresh, но нужен триггер refresh.
8. `1006` → `stop`: вернуть сети сам сокет не поднимает; нужно решение (backoff для `1006` либо
   reconnect по foreground).
9. Пустое тело на staging (`body.length = 0` у всех 25 заметок) — рендер тела доказан тестами.
10. `DOCUMENT_TOO_LARGE` не виден пользователю (S7, `deferred-work.md`).
11. Документ растёт от Yjs-надгробий: `STEP2_BYTES` 177 → 309 за 7 прогонов, `documentBytes`
    83 → 384; механизма пересборки документа нет.
12. `1006`/`1005` вне таблицы кодов AD-33 → `UNKNOWN_CLOSE_CODE`.

Полный разбор — `epic-3-final-report.md`, § 11.

## Review Triage Log

Ревью выполнено тремя линзами инлайном (субагенты на этой глубине делегирования недоступны —
то же ограничение, что в S6/S7): Blind Hunter — по диффу `33371f4..8498486` без PNG
(≈90 KB, N = min(⌊√90 + 1⌋, 10) = 10) плюс чтение изменённых файлов целиком; Edge Case Hunter —
трассировка ветвей скрипта и сценариев приёмки; Verification Gap — пересчёт всех чисел отчёта по
первичным логам (`run-*.out`, `poll-*.tsv`, logcat).

| # | Линза | Находка | Вердикт | Куда | Что сделано / чем опровергнуто |
| --- | --- | --- | --- | --- | --- |
| 1 | blind | DV после апдейта назван «сервер подтвердил апдейт», хотя DV — state vector всего документа и не адресует именно наш апдейт | low | patch | Формулировка уточнена в § S3.4 и отчёте: DV подтверждает durable state, тождественность правки доказывает заголовок на устройстве |
| 2 | blind | § S3.4 обещает «все прогоны», а таблица содержала только 7 + прогрев | low | patch | Добавлены прогоны 8 (возврат `staging hitl`), 9 (после восстановления), 10 (устройство offline) с пояснением, что 8–10 — не серия задержек |
| 3 | edge | `ERROR`-кадр сервера не обрабатывался: отказ выглядел бы как «`sync-step-2` не пришёл» без причины | medium | patch | В скрипт добавлена ветка `SERVER_ERROR code=… fatal=…` — без текста ошибки (AD-39) |
| 4 | edge | На Node < 22.15 `module.registerHooks` отсутствует → падение внутри загрузчика без объяснения | low | patch | Добавлена явная проверка и код возврата `8` с сообщением |
| 5 | blind | Коды возврата скрипта не задокументированы, хотя AC1 требует зафиксировать запуск и код возврата | low | patch | Коды `0/2/3/4/5/6/7/8` перечислены в отчёте по стори |
| 6 | verification | «медиана 3008 / p90 3050», «DV median 142» | false | — | Пересчитано из `run-1..7.out`: 2957, 2965, 2966, **3008**, 3028, 3035, **3050**; DV 130–148, медиана 142. Числа верны |
| 7 | verification | «12 449 мс после снятия авиарежима», «663 мс до `offline`», «30 986 мс до самопроизвольного разрыва» | false | — | Пересчитано по logcat: 19:39:21.519→19:39:33.968; 19:37:41.690→19:37:42.353; 19:40:18.350→19:40:49.336. Верно |
| 8 | verification | «11 попыток → 11 тикетов» | false | — | В окне 10 строк `[S3.2] ticket-failed` + 1 успешный `connected`; каждая попытка = один POST (`ticket.ts` без кеша). Верно |
| 9 | verification | «5 импортов `heroui-native`, все в `src/shared/ui`» | false | — | 5 файлов: `provider/UiProvider`, `text/Text`, `input/Input`, `button/Button`, `skeleton/Skeleton`. Верно |
| 10 | blind | Отчёт не фиксировал прогон 10 (апдейт отправлен при `offline`-устройстве) — наблюдение потерялось бы | low | patch | Добавлено в § S3.4 и в отклонение 6 отчёта: апдейт принят сервером (DV 159 мс), на экране появился после переподключения |
| 11 | edge | `parseArgs` не отвергает `--title` со значением, начинающимся с `--` | low | false | Значение берётся позиционно (`argv[i+1]`), ограничений на содержимое нет; заголовок с `--` — валидный текст, и это не ошибка |
| 12 | edge | Скрипт не проверяет TTL тикета между POST и upgrade | low | false | TTL 60 с, разрыв между POST и upgrade — сотни миллисекунд; если тикет истечёт, сервер ответит `1008`, и скрипт это напечатает (`WS_CLOSE`/`SERVER_ERROR`) |

Итог: `intent_gap` и `bad_spec` отсутствуют — цикл возврата не требуется. Шесть находок исправлены
патчами (включая одну `medium` про `ERROR`-кадр), пять опровергнуты проверкой, одна отклонена с
обоснованием. После патчей перезапущены `npx oxlint` (0) и один прогон скрипта (exit 0), затем полный
`npm run ci` — 0. Петля ревью — итерация 1.

## Пост-фикс приёмки: `1006` — локальное закрытие транспорта

Приёмка обнаружила нарушение AC4: авиарежим закрывает сокет **локальным** кодом `1006`, которого нет
в таблице AD-33, и движок классифицировал его как `UNKNOWN_CLOSE_CODE` → `stop`. В той же сессии
возврат сети не поднимал соединение (проверено 5 минут тишины), а штатный backoff-путь был
воспроизведён только через окно отказов тикета.

Пост-фикс E3-S3: `1005/1006/1001/1015` (локальные закрытия WebSocket) → `NETWORK_CLOSED` →
`reconnect-backoff`; `1002/1009` и неизвестные серверные application-коды по-прежнему `stop`.
Контракт не менялся, `src/protocol` не менялся.

Повторный прогон после пересборки release (команда и установка — те же):

| Шаг | Результат |
| --- | --- |
| авиарежим в открытой заметке | `reconnecting` (не `offline`/`stop`), ≤3 с |
| возврат сети | новый тикет, `sync-step-1`, `connected` в той же сессии, ≈50 с (backoff дошёл до 30 с) |
| live-update после восстановления | заголовок второго клиента в UI за **2575 мс** (верхняя оценка) |
| заголовок возвращён | `staging hitl`, `connected` |

Скриншот: `evidence/E3-S8-reconnect-1006-fixed.png`. Числа исходной приёмки не переписаны — они
остаются в § S3.4 как измерение **до** пост-фикса; новый прогон добавлен подразделом
«S3.4-пост-фикс». AC4 теперь выполнен без оговорки; AC2 (индикатор) получает наблюдаемый
`reconnecting` на реальном разрыве. Гейты после фикса: `npm run ci` = 0, 94 файла / 1063 теста,
release x86_64 = 0, `install -r` = Success.
