---
story: E3H-S1
epic: E3H
title: "Сессия после офлайн-старта и закрытие сокетов в signOut до wipe"
status: done
baseline_commit: ee4204a
depends_on: []
ad: [AD-33, AD-36, AD-37, AD-39, AD-50]
requirements: [FR1, FR2, NFR1, NFR3, NFR4, NFR8, NFR9, AR2, AR3]
---

# E3H-S1 — Сессия после офлайн-старта и сокеты при выходе

## Цель

Сделать так, чтобы холодный старт без сети не оставлял приложение «вошёл, но пользователя нет», и чтобы
выход закрывал сокеты раньше, чем сотрёт базу. Без этого остальные стори эпика не проверяются: заметка
не доходит до `connected`, а живой сокет пишет в хранилище, которое `signOut` уже вычищает.

## User story

Как пользователь, я хочу, чтобы после появления сети приложение само узнало, кто я, и открыло уже
открытую заметку, и чтобы выход гасил соединения до удаления данных, чтобы я не перезапускал процесс и
не терял чужую правку в окне между wipe и следующим кадром.

## Acceptance Criteria

**AC1**
**Given** холодный старт с refresh-токеном и сетевой ошибкой refresh: сессия `DEGRADED`, `userId === null`,
**When** сеть снова отвечает и приложение возвращается на экран (`AppState` → `active`) без убийства процесса,
**Then** выполняется refresh, затем `/me`, снимок сессии получает непустой `userId` и состояние
`AUTHENTICATED`,
**And** `requestId` переиспользуется внутри `REFRESH_RETRY_WINDOW_MS` (30 000) и сменяется после окна —
поведение `reserveRequestId` не ослабляется,
**And** интервал повтора равен 5 000 мс и не меньше: второго, более частого таймера нет.

**AC2**
**Given** refresh уже прошёл, `/me` один раз не удался, сессия `AUTHENTICATED`, `userId` всё ещё `null`
(дыра после одноразового `restorePrincipal`),
**When** проходит 5 000 мс, либо приложение становится `active`, либо открыта заметка,
**Then** тот же повтор вызывается снова, пока `userId` пуст,
**And** повтор принадлежит контроллеру сессии (`src/shared/lib/session/controller.ts`), а не только
`useActiveWorkspace`: размонтирование списка таймер не останавливает,
**And** открытая заметка (`noteSession` / `useOpenNote`) запускает этот же повтор, а не свой интервал,
**And** пока `userId === null`, сокет не открывается (ранний выход в `openRealtime` сохраняется),
**And** как только `userId` появился, уже открытая заметка доходит до попытки соединения без смены маршрута
и без перезапуска процесса,
**And** NetInfo и любая новая зависимость не добавляются.

**AC3**
**Given** в реестре realtime есть хотя бы один открытый сокет,
**When** вызывается `signOut()` и ничего больше,
**Then** `epoch` увеличивается ровно на 1,
**And** все сокеты закрываются в этом же шаге и строго до `wipeSessionData`,
**And** после разрешения `signOut` `realtimeSocketsCount()` равен 0, таймеры ping/awareness этого реестра
не висят,
**And** тест не вызывает `closeAllRealtime()` отдельным актом: закрытие — следствие `signOut`,
**And** `wipe.ts` по-прежнему не импортирует realtime,
**And** если прямой импорт `shared/lib/realtime` из `shared/lib/session` запрещён циклом или Steiger,
`signOut` принимает порт `closeSockets`, а синглтон в `src/shared/lib/session/index.ts` (либо композиция
в `app/`, если и этот импорт незаконен) передаёт `closeAllRealtime`. Поведение AC то же.

**AC4**
**Given** ответ refresh или `/me`, пришедший после `signOut`,
**When** он применяется,
**Then** старый `epoch` отбрасывается до записи (существующий `applyInEpoch`), токены и `userId` не
возвращаются в снимок,
**And** в логах теста нет refresh-токена, access-токена и тела `/me`.

**AC5**
**Given** release-сборка x86_64 и `emulator-5554`,
**When** сценарий такой: авиарежим → холодный старт → сессия без `userId` → открыть заметку, у которой
уже есть локальный снимок → выключить авиарежим, процесс не убивать,
**Then** у сессии появляется `userId`, индикатор заметки доходит до `note-connection-connected`,
**And** шаги, команды и наблюдаемый результат записаны в отчёт стори; скриншот —
`_bmad-output/implementation-artifacts/evidence/E3H-S1-offline-start-connected.png`
(`cmd /c "adb exec-out screencap -p > …"`),
**And** если `userId` уже есть, а заметка остаётся `offline` — это другой дефект (движок, не сессия).
Его не чинить в этой стори: зафиксировать в отчёте и остановиться (триггер Q4).

**AC6**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `git diff ee4204a -- package.json contracts ARCHITECTURE-SPINE.md` не содержит новых зависимостей,
правок контракта и spine,
**And** `REALTIME_BACKOFF_INITIAL_MS` остаётся 250, `REALTIME_BACKOFF_MAX_MS` — 30000,
`REALTIME_PING_INTERVAL_MS` — 25000 (замер ping — стори S5).

## Файлы/пути

- `src/shared/lib/session/controller.ts` — повтор, пока `userId` пуст; `signOut` закрывает сокеты до wipe
- `src/shared/lib/session/index.ts` — проводка `closeAllRealtime` в синглтон, если импорт законен
- `src/shared/lib/session/__tests__/controller.test.ts` — часы, окно `requestId`, повтор после неудачного `/me`
- `src/shared/lib/session/__tests__/wipe.test.ts` — реестр пуст как следствие `signOut`, не отдельного закрытия
- `src/entities/workspace/model/useActiveWorkspace.ts` — локальный интервал 5 с не остаётся единственным
  владельцем; значение 5 000 не уменьшается
- `src/entities/note/model/noteSession.ts`, `src/entities/note/model/useOpenNote.ts` — тот же повтор, пока
  `userId` пуст; сокет по-прежнему не открывается без `userId`
- `src/shared/lib/realtime/engine.ts` — только потребление `closeAllRealtime` / `realtimeSocketsCount`,
  таблицу кодов и backoff не менять
- `_bmad-output/implementation-artifacts/evidence/E3H-S1-offline-start-connected.png`
- `_bmad-output/implementation-artifacts/measurements.md` — подраздел `E3H.1` (факт: был ли `userId` пуст,
  дошла ли заметка до `connected`; § S3.1–S3.4 не переписывать)

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/shared/lib/session
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts
```

Устройство (только `emulator-5554`):

```text
adb -s emulator-5554 shell cmd connectivity airplane-mode enable
adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb -s emulator-5554 shell cmd connectivity airplane-mode disable
```

Скриншот — через `cmd /c`, не через перенаправление PowerShell в PNG.

## Вне объёма

Редактор, WebView, ввод, awareness-UI. Outbox, sync, change feed. Purge при `ACCESS_REVOKED` (сокет на
этот код по-прежнему закрывает таблица Epic 3, строки не стираются). Предел документа, потолок кадра,
подпись строки, два экрана отказа, повтор `openAppDatabase`, счётчики хвоста, засев тела, замер ping,
смена backoff, правка `contracts/`, spine, `src/protocol/`, `transport.ts`, новые зависимости.
Починка движка, если при уже известном `userId` заметка остаётся `offline`.

## Ссылки на AD

- AD-33 — сокет не открывается без `userId`; один сокет на пару; backoff этой стори не меняется.
- AD-36 — офлайн-старт не logout; `requestId` в окне 30 с; logout явный, epoch до применения ответов.
- AD-37 — wipe скоупится пользователем и идёт после закрытия сокетов.
- AD-39 — токены не логируются.
- AD-50 — `wipe.ts` не тянет realtime; закрытие подставляется в композиции.

## Задачи (чеклист)

- [x] Повтор refresh/`/me`, пока `userId` пуст, живёт в контроллере сессии. Интервал 5 000, не чаще.
- [x] Foreground (`active`) запускает попытку сразу. Размонтирование списка повтор не убивает.
- [x] Открытая заметка вызывает тот же повтор и не открывает сокет без `userId`.
- [x] Окно `requestId` 30 000 не изменилось. Тест на повтор внутри окна и смену после.
- [x] `signOut` закрывает все сокеты в шаге epoch и до wipe. Тест вызывает только `signOut`.
- [x] `wipe.ts` не импортирует realtime. Порт, если прямой импорт запрещён.
- [x] Прогон на `emulator-5554`: офлайн-старт → сеть → `userId` и `connected`. Скриншот и `E3H.1`.
- [x] Гейты 0. `package.json`, `contracts/`, spine без diff этой стори.
- [x] Отчёт по стори и коммит `feat(E3H-S1): …` делает разработчик стори, не нарезка.

## Отчёт по сборке

Повтор сессии после офлайн-старта живёт в контроллере: один интервал 5000 мс и немедленный `AppState → active`. Список больше не держит свой таймер. `DEGRADED` по-прежнему зовёт refresh, даже если `userId` уже известен. `AUTHENTICATED` без принципала повторяет только `/me`. Заметка без `userId` зовёт тот же повтор и сокет не открывает. `signOut` закрывает все сокеты в шаге `epoch + 1`, до сети и до wipe. Поздний refresh не пишет токены.

Противоречия со spine и контрактом нет. `wipe.ts` realtime не импортирует. Steiger пропустил `session → closeAllRealtime` (один сегмент `shared/lib`). NetInfo не добавлялся. Backoff 250…30000 и ping 25000 не менялись. Движок не чинился: Q4 не сработал, после сети тот же процесс дошёл до `connected` (`measurements.md` § E3H.1, скриншот `evidence/E3H-S1-offline-start-connected.png`).

Вне стори: S2–S5, редактор, outbox, sync, purge, `contracts/`, spine, backend.

Ревью: `blind-hunter` разобран в спеке. Два патча — условный `clearTokens` своей пары и `finally` на весь `signOut`. Слои `edge-case-hunter` и `verification-gap` вернули HTTP 403, второго прогона не было.

Гейты после патчей: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 0 (1070), `npm run ci` 0.
