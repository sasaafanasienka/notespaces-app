---
title: 'E3H-S1: сессия после офлайн-старта и сокеты в signOut до wipe'
type: 'bugfix'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
baseline_commit: e673ff9bed2edf53a6104f1d379a37c6b21fe61b
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening/stories/E3H-S1-session-offline-start-and-signout-sockets.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-3-hardening/epics.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Холодный старт без сети оставляет `DEGRADED` и `userId === null`: повтор 5 с живёт только в `useActiveWorkspace` и умирает вместе со списком, а одноразовый `/me` после refresh не повторяется. `signOut` растит `epoch` и делает wipe, не закрыв сокеты, поэтому кадр ещё пишет в уже стираемую базу.

**Approach:** Один повтор, пока `userId` пуст, живёт в контроллере сессии (интервал 5 000 и немедленный `AppState → active`). Открытая заметка вызывает тот же повтор и не открывает сокет без `userId`; появление `userId` доводит уже открытую заметку до попытки соединения. `signOut` закрывает все сокеты в шаге роста `epoch` и строго до wipe.

## Boundaries & Constraints

**Always:** AD-36 (офлайн не logout; `requestId` в окне 30 000; старый `epoch` отбрасывается до записи). AD-33 (сокет только с `userId`; backoff 250…30 000 не менять). AD-37 (wipe после закрытия сокетов). AD-39 (токены, тикет, пароль, тело `/me` не логируются). AD-50 (импорт только вниз; `wipe.ts` не импортирует realtime; порт `closeSockets`, если прямой импорт session → realtime запрещён). Повтор и подписка на `AppState` — в контроллере, не в массивах зависимостей React. Интервал ровно 5 000, второго более частого таймера нет.

**Never:** NetInfo и любые новые зависимости. Правки `contracts/`, `ARCHITECTURE-SPINE.md`, backend, `src/protocol/`, `transport.ts`. Смена `REALTIME_BACKOFF_*` и `REALTIME_PING_INTERVAL_MS`. Починка движка, если при уже известном `userId` заметка остаётся `offline` (триггер Q4 — только запись в отчёт). Стори S2–S5. Редактор, outbox, sync, purge.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Офлайн-старт | refresh-токен, сеть refresh упала: `DEGRADED`, `userId === null` | Через 5 000 или по `active` — refresh, затем `/me`; снимок `AUTHENTICATED` с непустым `userId` | Сетевой отказ остаётся `DEGRADED`, токены на месте |
| Окно requestId | Повтор внутри 30 000 и после окна | Тот же `requestId` внутри окна, новый после | Не ослаблять `reserveRequestId` |
| Дыра `/me` | Refresh прошёл, `/me` один раз упал: `AUTHENTICATED`, `userId === null` | Тот же повтор снова, пока `userId` пуст; размонтирование списка таймер не останавливает | Отказ `/me` не переводит в `REJECTED` |
| Заметка без userId | Открыта заметка, `userId === null` | Вызов того же повтора; `openRealtime` выходит сразу; сокет не открывается | Свой интервал заметки запрещён |
| userId появился | Заметка уже открыта, маршрут тот же | Попытка соединения без перезапуска процесса | — |
| signOut | В реестре есть сокет | `epoch + 1`; все сокеты закрыты в этом шаге до `wipeSessionData`; после `signOut` счётчик 0, ping/awareness этого реестра не висят | Тест вызывает только `signOut` |
| Поздний ответ | refresh или `/me` после `signOut` | Старый `epoch` отброшен до записи; токены и `userId` не возвращаются | В логах нет токенов и тела `/me` |
| REJECTED | Сервер отказал refresh | Повтора нет | Семейство не ретраится |

</frozen-after-approval>

## Code Map

- `src/shared/lib/session/controller.ts` — `reserveRequestId`, `performRefresh` (строка ~230, без проверки `epoch` до `persistTokens`), `restorePrincipal` (одноразовый `/me`), `signOut` (~444, epoch до сети, wipe без закрытия сокетов). Сюда: таймер 5 000, `ensurePrincipal`, порт `closeSockets`, порт `AppState`, отсев старого `epoch` до записи токенов.
- `src/shared/lib/session/index.ts` — синглтон. Проводка `closeAllRealtime`, если импорт из `../realtime` законен для Steiger.
- `src/shared/lib/session/wipe.ts` — не импортирует realtime. Не менять состав таблиц.
- `src/shared/lib/session/__tests__/controller.test.ts` — часы через `now`; окно `requestId` уже есть (~419). Добавить таймер, дыру `/me`, foreground, поздний ответ. Инъектировать таймеры: иначе `DEGRADED`-тесты оставят живой `setInterval`.
- `src/shared/lib/session/__tests__/wipe.test.ts` — сейчас сам вызывает `closeAllRealtime` после wipe (~180). Переписать страж: пустой реестр — следствие `signOut`.
- `src/entities/workspace/model/useActiveWorkspace.ts` — `DEGRADED_REFRESH_RETRY_MS = 5000` и `setInterval` (~131). Убрать локальный интервал: второй таймер сдвинулся бы чаще 5 000. Эффект `refresher.refresh` не трогать (`projectionTriggerDeps.test.ts`).
- `src/entities/note/model/noteSession.ts` — `openRealtime` ранний выход при `userId === null` (~362). Сохранить. Здесь же вызов `recoverPrincipal`, не интервал. Смена `userId` уже меняет ключ и заново вызывает `openRealtime` (~640).
- `src/entities/note/model/useOpenNote.ts` — передать повтор в контроллер. Не добавлять `useEffect` с таймером.
- `src/entities/session/model/sessionAuth.ts` — отдать `ensurePrincipal`. `useSession.ts` — один раз подписать `AppState` (адаптер среза, как у note/workspace: кросс-импорт срезов запрещён).
- `src/shared/lib/realtime/engine.ts` — `closeAllRealtime` / `realtimeSocketsCount` уже есть. Файл не менять: backoff и таблица кодов.
- `app/_layout.tsx` — не обязателен, если подписка живёт в `useSessionBootstrap`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/session/controller.ts` -- повтор 5 000, пока `userId` пуст (`DEGRADED` или `AUTHENTICATED` без принципала); `active` сразу; `signOut` закрывает сокеты до wipe; старый `epoch` не пишет токены -- AC1–AC4
- [x] `src/shared/lib/session/index.ts` -- передать `closeAllRealtime` в синглтон -- AD-50
- [x] `src/entities/session/model/useSession.ts` -- подписать `AppState` на контроллер -- AC1
- [x] `src/entities/workspace/model/useActiveWorkspace.ts` -- снять локальный `setInterval` -- один таймер
- [x] `src/entities/note/model/noteSession.ts` -- тот же повтор при `userId === null`; ранний выход сокета сохранить -- AC2
- [x] `src/entities/note/model/useOpenNote.ts` -- прокинуть повтор из `auth` -- AC2
- [x] `src/shared/lib/session/__tests__/controller.test.ts` -- окно `requestId`, дыра `/me`, foreground, поздний ответ без токенов в логах -- матрица
- [x] `src/shared/lib/session/__tests__/wipe.test.ts` -- реестр пуст после одного `signOut` -- AC3
- [x] `src/entities/note/model/__tests__/noteSession.test.ts` -- без `userId` сокета нет и повтор вызван; с `userId` — попытка соединения -- AC2
- [x] Эмулятор `emulator-5554` и `measurements.md` раздел `E3H.1` -- AC5. Если `userId` есть, а заметка `offline` — не чинить, записать Q4

**Acceptance Criteria:**
- Given холодный старт `DEGRADED` без `userId`, when проходит 5 000 или `AppState` становится `active`, then refresh и `/me` дают `AUTHENTICATED` и непустой `userId`, а `requestId` живёт в окне 30 000.
- Given `signOut` при открытом сокете, when промис разрешился, then `epoch` вырос на 1, сокеты закрыты до wipe, `realtimeSocketsCount()` равен 0.
- Given ответ refresh или `/me` после `signOut`, when он доходит, then токены и `userId` в снимок не возвращаются.

## Implementation Notes

- Один таймер 5000 мс в контроллере. Локальный `setInterval` списка снят, иначе два таймера сдвинулись бы чаще 5 с. `DEGRADED` с уже известным `userId` тоже повторяет refresh: это поведение E2, его нельзя потерять вместе с хуком.
- `AUTHENTICATED` и пустой `userId` повторяют только `/me`, без ротации пары.
- `closeSockets` вызывается синхронно сразу после `epoch + 1`, до `await api.signOut()` и до wipe. Синглтон передаёт `closeAllRealtime`. Steiger это пропустил: `shared/lib/session` и `shared/lib/realtime` — один сегмент.
- `AppState` подписывается из `useSessionBootstrap` через адаптер среза. Движок `react-native` не импортирует.
- Поздний refresh сверяет `epoch` до `persistTokens`. Если vault успели записать после logout — `clearTokens` только пока в памяти ещё эта пара. `loadUser` по-прежнему отбрасывает `/me` до dispatch.
- `signOut`: `acceptRecovery` возвращается в `finally` всего выхода, не только после wipe. Сбой `closeSockets` не отменяет wipe.
- Устройство: `emulator-5554`, release x86_64. Офлайн-старт `DEGRADED`, заметка `offline`, после снятия авиарежима тот же процесс дошёл до `connected`. Q4 не сработал. Числа в `measurements.md` § E3H.1.

## Spec Change Log

## Review Triage Log

Слои `edge-case-hunter` и `verification-gap` вернули HTTP 403 и отчёта не дали. Ниже только `blind-hunter`.

- `performRefresh` голый `return` при смене `epoch`, затем `establishSession` всё равно зовёт `loadUser` — **low**, reject. Запись токенов до `persist` не происходит, `loadUser` отбрасывает `/me` до dispatch. Исход «сессия восстановилась» не наступает. Ветка нового типа ошибки шире прямой правки.
- `persistTokens` пишет пару в память до `vault.set`, затем безусловный `clearTokens` после logout мог стереть уже новый вход — **medium**, patch. `clearTokens` вызывается только если в памяти всё ещё эта пара. Гонка `vault.set`/`vault.delete` в самом `persistTokens` старше стори и тем же патчем не лечится.
- `acceptRecovery = false` возвращался только в `finally` wipe: бросок `closeSockets` или `clearTokens` оставлял повтор выключенным на весь процесс — **medium**, patch. Внешний `finally` всегда делает `signed-out` и возвращает флаг; `closeSockets` пойман, wipe не пропускается.
- `attachAppState` не читает текущий `active`, событие во время `restoring` проглатывается — **false**. Матрица: повтор через 5000 или по переходу в `active`. Уже открытый экран закрывает интервал. Застрявшего `DEGRADED` нет.
- Тест позднего ответа не проверял `gate.release !== null`, поэтому якобы мог пройти без позднего 200 — **false**. `await bootstrap` ждёт тот же refresh: без `release` тест висит и не зеленеет. Утверждение `not.toBeNull()` добавлено, чтобы падение было явным.
- Тест `signOut` на пустом vault/db и с `setTimeout: () => 0` не доказывает wipe строк и остановку ping — **low**, reject. `order` фиксирует `close` раньше `openDatabase`, `realtimeSocketsCount() === 0` значит `teardown` → `discardSocket` (`ping.stop`, `awareness.destroy`). Пустые строки — отдельный уже существующий тест wipe. Сид ради этого стража шире прямой правки.
- Не было теста, что `DEGRADED` с уже известным `userId` всё ещё зовёт refresh; `REJECTED` вызывает `fire()` при `delay() === null` — **low** на дыру теста, patch тестом `retries refresh while DEGRADED even when userId is already known`. `delay() === null` и есть «интервал не висит»: `fire` при живом интервале отправил бы второй refresh, а `REJECTED` его не планирует.

## Verification

**Commands:**
- `npx tsc --noEmit` -- expected: код 0
- `npx oxlint` -- expected: код 0
- `npx steiger ./src` -- expected: код 0
- `npx vitest run` -- expected: код 0
- `npm run ci` -- expected: код 0
- `git diff e673ff9 -- package.json contracts ARCHITECTURE-SPINE.md` -- expected: пусто

**Manual checks (if no CLI):**
- `emulator-5554`: авиарежим → force-stop → старт → заметка с локальным снимком → снять авиарежим, процесс не убивать. Ожидание: `userId` и `note-connection-connected`. Скриншот через `cmd /c` в `_bmad-output/implementation-artifacts/evidence/E3H-S1-offline-start-connected.png`.
