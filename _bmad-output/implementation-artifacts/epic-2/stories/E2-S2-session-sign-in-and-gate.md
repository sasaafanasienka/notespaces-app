---
story: E2-S2
epic: 2
title: "Сессия — четыре состояния, SecureStore, single-flight refresh, epoch, вход/регистрация и session gate"
status: done
baseline_commit: 8659389
depends_on: [E2-S1]
ad: [AD-12, AD-13, AD-36, AD-37, AD-38, AD-39, AD-41, AD-45, AD-50, AD-52, AD-53]
requirements: [R1, NFR1, NFR2, NFR3, NFR7, UX-DR1, UX-DR3]
---

# E2-S2 — Сессия: состояния, SecureStore, single-flight refresh, epoch, вход и gate

## Цель

Пользователь регистрируется и входит на staging, access/refresh лежат только в SecureStore, перезапуск приложения восстанавливает сессию (в том числе без сети — через `DEGRADED`), refresh — single-flight с `requestId` и 30-секундным окном повтора, logout возможен только явным действием и очищает данные, а экран входа и session gate не пускают в приложение без сессии.

## User story

Как пользователь, я хочу войти в свой аккаунт и оставаться в нём даже без связи, чтобы приложение не выкидывало меня из-за плохой сети и не стирало мои данные.

## Acceptance Criteria

**AC1**
**Given** движок сессии,
**When** смотрю его состояния,
**Then** их ровно четыре — `AUTHENTICATED`, `DEGRADED`, `REJECTED`, `LOGGED_OUT` (AD-36) — плюс клиентская фаза `restoring` («решение ещё не принято»; это не пятое состояние и не сохраняется),
**And** переходы покрыты таблицей тестов: успешный вход/refresh → `AUTHENTICATED`; сетевой отказ refresh → `DEGRADED`; отказ сервера на refresh (`401`/`409`) → `REJECTED`; явный logout → `LOGGED_OUT`; `DEGRADED` → `AUTHENTICATED` при следующем успешном refresh.

**AC2**
**Given** холодный старт с сохранённым refresh-токеном,
**When** приложение запускается,
**Then** движок всегда пытается refresh; успех → `AUTHENTICATED` (+ `GET /me` для `userId`), сетевой отказ/таймаут → `DEGRADED` (офлайн-чтение разрешено, выгрузка запрещена), `401`/`409` → `REJECTED` (refresh-токен удалён, данные и access-токен не используются, только чтение), токенов нет → `LOGGED_OUT`,
**And** ни один из этих путей не вызывает wipe базы: данные удаляются только явным logout.

**AC3**
**Given** N параллельных запросов получают `401`,
**When** сессия реагирует,
**Then** уходит ровно один `POST /auth/refresh` (single-flight), все ожидающие получают результат одного промиса и повторяют свои запросы по одному разу,
**And** `requestId` создаётся один раз на попытку и повторяется только внутри 30-секундного окна (`REFRESH_RETRY_WINDOW_MS`); смена `requestId`, повтор вне окна и replay дают `REJECTED` без ретрая,
**And** поведение воспроизводит трассы фикстуры `refresh`: `sameRequestId`, 10 с → та же пара токенов; другой `requestId` → `FAMILY_REVOKED`; тот же `requestId`, 31 с → `FAMILY_REVOKED`.

**AC4**
**Given** токены,
**When** смотрю, где они лежат,
**Then** только `expo-secure-store` 58.0.2 (точный пин в `package.json`) через интерфейс `TokenVault` (`get/set/delete`, ключи `session.access`, `session.refresh`, `session.accessExpiresAt`); в тестах — in-memory реализация,
**And** `expo-secure-store` импортируется ровно в одном модуле (`shared/lib/session/vault/secureStoreVault.ts`); токенов нет в SQLite, `raw_json`, URL, `console`, сообщениях ошибок и названиях навигации — это подтверждают grep-AC и тест, перехватывающий `console.*`.

**AC5**
**Given** операция, начатая до logout,
**When** её ответ приходит после logout,
**Then** он отбрасывается по `epoch` **до** применения: состояние сессии не меняется, в базу ничего не пишется,
**And** каждая исходящая операция несёт `epoch`, а явный logout инкрементирует его ровно один раз (тест: промис, разрешённый после logout, не оставляет строк в `notes`/`sync_state`).

**AC6**
**Given** явный logout,
**When** пользователь подтверждает действие,
**Then** сессия делает best-effort `POST /auth/logout` (отказ сети не мешает), удаляет оба токена из SecureStore и выполняет полный wipe (`notes`, `yjs_snapshot`, `sync_state`) одной эксклюзивной транзакцией, состояние → `LOGGED_OUT`,
**And** автоматического logout нет ни в одном пути (grep: единственные вызовы — `features/auth` и тесты); `DEGRADED` и `REJECTED` данные не чистят (AD-37).

**AC7**
**Given** экран входа,
**When** пользователь вводит email и пароль,
**Then** доступны оба действия (вход и регистрация), кнопка блокируется на время запроса, ошибки типизированы и человекочитаемы: `401` → «неверный email или пароль», `409` при регистрации → «аккаунт уже существует», `422` → перечень полей, сетевой отказ → «нет сети», всё остальное → общий текст без деталей сервера,
**And** пароль не отображается открытым текстом по умолчанию, стирается из состояния после отправки и не логируется; экран собран только из `shared/ui`, без hex и `StyleSheet`.

**AC8**
**Given** маршрутизация Expo Router,
**When** приложение стартует,
**Then** `app/_layout.tsx` показывает заставку/скелетон в фазе `restoring`, уводит на `/sign-in` при `LOGGED_OUT` и `REJECTED`, рендерит стек при `AUTHENTICATED` и `DEGRADED`,
**And** `DEGRADED` не уводит на вход; при валидной сессии нет вспышки экрана входа (gate читает состояние до первого кадра контента); `pages` не импортируют `shared/lib` (Steiger), а состояние приходит только из `entities/session`.

**AC9**
**Given** `expo-secure-store` — нативный модуль,
**When** проверяю на устройстве,
**Then** release-сборка **пересобрана** (`.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` в `android/`), APK переустановлен (`adb install -r`), на эмуляторе проходит регистрация тестового аккаунта на staging, `am force-stop` + `am start -W` сохраняет сессию (refresh single-flight), явный logout возвращает на экран входа и оставляет базу пустой,
**And** без пересборки AC не считается выполненным: старый APK не содержит модуля SecureStore.

**AC10**
**Given** живой staging,
**When** выполняю ручную проверку эндпоинтов (`System.Net.Http.HttpClient`, заголовки — `TryAddWithoutValidation`),
**Then** на **одноразовом** аккаунте, созданном тут же для пробы (не на приёмочном): `POST /v1/auth/register` → `200` + `TokenPair`, `POST /v1/auth/login` → `200`, `GET /v1/me` → `200` + `User`, `POST /v1/auth/refresh` с тем же `requestId` → `200` и та же пара, повтор с другим `requestId` → `409` (`TOKEN_REUSE_DETECTED`, семейство отозвано), `POST /v1/auth/logout` → `204`, `GET /v1/me` без токена → `401` + `application/problem+json`,
**And** destructive-проба replay refresh **запрещена на засеянном приёмочном аккаунте**: повтор с другим `requestId` отзывает всё семейство токенов, и аккаунт после этого отвечает `401`/`409` — приёмка эпика станет невыполнимой; для приёмочного аккаунта проверяются только неразрушающие вызовы (`login`, `me`, refresh **с тем же** `requestId`, `logout`),
**And** результат destructive-пробы фиксируется как «семейство отозвано» на одноразовом аккаунте, а в отчёт попадает только email без пароля; `curl.exe` не используется (теряет кавычки в заголовках).

**AC11**
**Given** гейты и тесты,
**When** запускаю `npm run ci`,
**Then** код 0; тесты не ходят в сеть (транспорт подменён), не требуют рендера (логика в чистом ядре `features/auth/model/signInState.ts` и `shared/lib/session/machine.ts`),
**And** `entities/session` и `features/auth` — непустые срезы с публичным API и реальным потребителем (`app/_layout.tsx`, `src/pages/sign-in`, `src/pages/notes-list`).

## Файлы/пути

- `src/shared/lib/session/` — `machine.ts` (чистые состояния и переходы), `controller.ts` (bootstrap, single-flight refresh, `epoch`, logout), `api.ts` (register/login/refresh/logout/me через `shared/api`), `vault/types.ts`, `vault/secureStoreVault.ts`, `wipe.ts`, `index.ts`
- `src/shared/lib/core/ulid.ts` (+ `__tests__/ulid.test.ts`) — `requestId` без новых зависимостей
- `src/entities/session/` — `model/useSession.ts`, `model/types.ts`, `ui/SessionNotice.tsx`, `index.ts`
- `src/features/auth/` — `model/signInState.ts`, `ui/SignInForm.tsx`, `ui/SignOutButton.tsx`, `index.ts`
- `src/pages/sign-in/` — `ui/SignInPage.tsx`, `index.ts`
- `app/_layout.tsx` (gate), `app/sign-in.tsx`
- тесты: `src/shared/lib/session/__tests__/machine.test.ts`, `.../controller.test.ts` (включая трассы фикстуры `refresh`), `.../vault/__tests__/secureStoreVault.test.ts` (на фейковом адаптере), `src/features/auth/model/__tests__/signInState.test.ts`
- `package.json` (`expo-secure-store` 58.0.2, точный пин)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Сборка и устройство (обязательно — нативный модуль):

```powershell
$env:ANDROID_HOME='C:\AndroidSdk'; $env:ANDROID_SDK_ROOT='C:\AndroidSdk'
$env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
adb install -r app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
```

Staging-probe (без `curl.exe`, креды — из `.env.local`, в отчёт только email):

```powershell
$base = 'https://notespaces-backend-staging.afanasienka.workers.dev/v1'
# Одноразовый аккаунт (создать перед пробой, не приёмочный):
# POST /auth/register -> 200, POST /auth/login -> 200, GET /me -> 200,
# POST /auth/refresh (тот же requestId) -> 200 та же пара,
# повтор с другим requestId -> 409 TOKEN_REUSE_DETECTED (семейство отозвано), POST /auth/logout -> 204
# HttpClient обязателен: TryAddWithoutValidation для Authorization; curl.exe теряет кавычки
```

Grep-AC:

```powershell
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'expo-secure-store'   # один модуль
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'accessToken|refreshToken' -Context 0,0
# ни одного console.* рядом с токенами, ни одного SQL с токенами
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'    # пусто
```

## Вне объёма

Workspace и проекция заметок (E2-S3), контент и заголовок (E2-S4), prefetch (E2-S5), бюджет и вытеснение (E2-S6), финальный экран списка и офлайн-сценарии (E2-S7), приёмка эпика (E2-S8); восстановление пароля, смена email, OAuth, magic link, биометрия, «запомнить меня», роли и приглашения workspace, refresh по таймеру (только по `401` и по холодному старту), Sentry.

## Ссылки на AD

- AD-12 (родительский) — ротация сессий, `requestId`, 30-секундное окно повтора.
- AD-13 — только email/пароль, никаких писем и magic link.
- AD-36 — четыре состояния, refresh на холодном старте, `DEGRADED` вместо logout, `epoch`, токены не в URL.
- AD-37 — данные нечисты при `DEGRADED`/`REJECTED`, полный wipe при явном logout/смене пользователя.
- AD-38 — типизированные ошибки, `Unsupported` для неизвестного кода.
- AD-39 — никаких токенов и тел в логах.
- AD-41 — состояние сессии читается через `entities/session`, а не из глобального стора.
- AD-45 — staging-конфиг build-time; release x86_64 для проверки нативного модуля.
- AD-50 — `pages` не импортируют `shared/lib`; `entities/session` и `features/auth` появляются непустыми.
- AD-52, AD-53 — экран входа только из `shared/ui`, без hex и `StyleSheet`.

## Задачи (чеклист)

- [x] `shared/lib/core/ulid.ts`: 26 символов Crockford, время + 80 случайных бит, монотонность в одной мс, инъектируемый источник (`crypto.getRandomValues` при наличии, иначе fallback), тесты формата/монотонности/уникальности 10 000 за одну мс.
- [x] `machine.ts`: четыре состояния + фаза `restoring`, чистые переходы, тесты таблицы.
- [x] `controller.ts`: bootstrap, single-flight refresh, окно `requestId`, `epoch`, отбрасывание ответов старого поколения, logout + wipe.
- [x] `vault/secureStoreVault.ts` + `vault/types.ts`; in-memory vault для тестов.
- [x] `api.ts`: register/login/refresh/logout/me через `shared/api` (E2-S1), типизированные ошибки.
- [x] `entities/session`: `useSession`/`useSessionStatus` (`useSyncExternalStore` над движком), `SessionNotice` для `DEGRADED`.
- [x] `features/auth`: чистое ядро формы (валидация, состояния, маппинг ошибок) + `SignInForm` + `SignOutButton`.
- [x] `pages/sign-in` + `app/sign-in.tsx` + gate в `app/_layout.tsx` (заставка, редиректы, отсутствие вспышки).
- [x] Тесты: состояния, single-flight (1 refresh на N 401), трассы `refresh` из фикстур, `epoch`, wipe, маппинг ошибок формы, ULID.
- [x] Пересборка release x86_64 + установка APK + устройство (AC9), staging-probe на одноразовом аккаунте (AC10, destructive replay — только там).
- [x] Отчёт по стори: что сделано, чем проверено, отклонения (в т. ч. отсутствие `crypto.getRandomValues`), вопросы; коммит `feat(E2-S2): …`.

## Отчёт по сборке (2026-11-11)

Baseline: `8659389` — значение из front matter сохранено как есть (не перезаписано). HEAD на старте
сборки: `cb8fe2c` (`feat(E2-S1): …`); стори собрана поверх него. Дерево на старте было чистым.
`.env.local` читался только для staging-проб и ввода на устройстве, в коммит не входит; пароль не
печатался ни в логах, ни здесь. Добавлена одна зависимость — `expo-secure-store` 58.0.2 точным
пином (без `^`), `package-lock.json` обновлён этим пин-ом.

### Задачи

- [x] **AC1** — `src/shared/lib/session/machine.ts`: ровно четыре состояния (`AUTHENTICATED`,
  `DEGRADED`, `REJECTED`, `LOGGED_OUT`) и клиентская фаза `restoring` (bool в снимке, не состояние
  и не сохраняется). Переходы — `transition(state, event)` + `reduceSession`; `epoch` в редьюсере не
  меняется (его двигает только явный logout в контроллере). Таблица покрыта параметризованным
  тестом (26 тестов): успешный вход/refresh → `AUTHENTICATED`; сетевой отказ refresh → `DEGRADED`
  (в том числе из «решения ещё нет» на холодном старте); `401`/`409` → `REJECTED`;
  `DEGRADED` → `AUTHENTICATED` при следующем успешном refresh; logout → `LOGGED_OUT`.
- [x] **AC2** — `controller.ts` `bootstrap()`: читает vault и **всегда** пытается refresh; успех →
  `AUTHENTICATED` + `GET /me` для `userId`/email; сетевой отказ → `DEGRADED` (токены и данные
  остаются); `401`/`409` → `REJECTED` (оба токена удалены, данные не тронуты, только чтение);
  токенов нет → `LOGGED_OUT` без единого запроса; повторный `bootstrap()` ждёт тот же промис (один
  refresh). Тесты: 6 сценариев bootstrap + тест «не wipe на `DEGRADED`/`REJECTED`» с живой SQLite.
- [x] **AC3** — single-flight: `refreshAccess()` отдаёт один промис на всех; тест с настоящим
  клиентом и `FakeTransport`: три параллельных `GET …/content` получают `401` → ровно **один**
  `POST /auth/refresh`, все три повтора уходят с новым `Authorization`. `requestId` — ULID из
  `shared/lib/core/ulid.ts`, переиспользуется только внутри `REFRESH_RETRY_WINDOW_MS` (30 000 мс) и
  только для того же refresh-токена; тест фиксирует трассы фикстуры `refresh`: 10 с → тот же
  `requestId`, 31 с → новый. Повтор/смена `requestId` в клиенте не ретраятся (`reauthorize: false`
  для refresh), `409`/`401` → `REJECTED` без повтора (по одному запросу в тестах).
- [x] **AC4** — `TokenVault` (`vault/types.ts`) с ключами `session.access`, `session.refresh`,
  `session.accessExpiresAt`; `vault/secureStoreVault.ts` — единственное место с `expo-secure-store`
  (grep: один файл). В тестах — in-memory vault и фейковый адаптер; нативный модуль в Node не
  загружается (ленивый `import()`). Токенов нет в SQLite, `raw_json`, URL, `console` и сообщениях
  ошибок: тест перехватывает `console.*` на полном цикле вход→logout и проверяет, что ни один
  аргумент не содержит токен/пароль, а URL запросов — без токенов; SQL с токенами — 0 совпадений.
- [x] **AC5** — `epoch`: снимок несёт поколение; `signOut()` инкрементирует его ровно один раз;
  `applyInEpoch(epoch, task)` проверяет поколение до открытия транзакции, внутри неё и после задачи
  (при смене — откат через `StaleEpochError`). Тест: промис, разрешённый **после** logout, даёт
  `{applied: false}` и не оставляет строк в `notes`/`sync_state`; отдельный тест — запись с
  актуальным поколением применяется, со старым — даже не открывает базу.
- [x] **AC6** — `signOut()`: epoch → best-effort `POST /auth/logout` (отказ сети/`401` не мешает) →
  удаление трёх ключей из vault → полный wipe (`notes`, `yjs_snapshot`, `sync_state`) **одной**
  эксклюзивной транзакцией → `LOGGED_OUT`. Тесты: wipe с живой SQLite, wipe при сетевом отказе
  logout, «`DEGRADED`/`REJECTED` не чистят». Автоматического logout нет: grep вызовов `signOut` —
  только `features/auth` (кнопка), `entities/session` (реэкспорт действия), движок и тесты.
- [x] **AC7** — `features/auth/model/signInState.ts` (чистое ядро) + `ui/SignInForm.tsx`: оба
  действия доступны, кнопки блокируются на время запроса, пароль скрыт (`secureTextEntry`),
  стирается из состояния при отправке и не логируется. Маппинг ошибок: `401` → «Неверный email или
  пароль», `409` при регистрации → «Аккаунт с таким email уже существует», `422` → перечень полей
  из `ValidationProblem.errors`, сеть → «Нет сети», остальное → общий текст (тест: серверный
  `traceId` не протекает). Экран собран из `shared/ui`; для ввода добавлен `shared/ui/input`.
- [x] **AC8** — gate в `app/_layout.tsx`: `restoring` → скелетон, `LOGGED_OUT`/`REJECTED` → только
  `/sign-in`, `AUTHENTICATED`/`DEGRADED` → стек (`DEGRADED` не уводит на вход). Реализовано через
  `Stack.Protected` (см. «Решения», п. 2): маршруты не «пере-навигируются» после первого кадра, а
  недоступны, поэтому вспышки экрана входа нет. Состояние приходит только из `entities/session`
  (`useSyncExternalStore`); `pages` не импортируют `shared/lib` (Steiger `local/pages-no-shared-lib`
  и grep: 0). `src/pages/notes-list` получил `SessionNotice` (баннер `DEGRADED`) и `SignOutButton`.
- [x] **AC9** — release-сборка пересобрана и установлена: `:app:assembleRelease
  -PreactNativeArchitectures=x86_64` → `BUILD SUCCESSFUL` (exit 0), `adb install -r` → `Success`.
  На устройстве: вход/регистрация на staging → список; `am force-stop` + `am start -W` → сессия
  восстановлена (refresh, экран входа не появлялся); явный logout → экран входа; повторный
  холодный старт → остаётся вход; повторный вход → «Всего: 0» (wipe сработал: до logout было 1000
  строк). Дополнительно: `adb install -r` поверх работающей сессии сохраняет её (SecureStore), а
  авиарежим на холодном старте даёт `DEGRADED` — приложение открывается со списком и баннером, не
  выкидывая на вход. Скриншоты — в [`evidence`](../../evidence):
  [вход](../../evidence/E2-S2-sign-in.png),
  [список после регистрации](../../evidence/E2-S2-notes-list-after-register.png),
  [восстановление после перезапуска](../../evidence/E2-S2-session-restored-after-restart.png),
  [подтверждение выхода](../../evidence/E2-S2-sign-out-confirm-final.png),
  [после выхода](../../evidence/E2-S2-after-sign-out.png),
  [пустая база после wipe](../../evidence/E2-S2-empty-database-after-wipe.png),
  [`DEGRADED` офлайн](../../evidence/E2-S2-degraded-offline.png).
- [x] **AC10** — живые пробы staging через `System.Net.Http.HttpClient` (`TryAddWithoutValidation`;
  `curl.exe` не использовался). **Приёмочный аккаунт** (только неразрушающие вызовы):
  `POST /auth/login` → `200`, `GET /me` → `200` (email совпал), `POST /auth/refresh` с тем же
  `requestId` дважды → `200`/`200` и **та же пара** токенов, `POST /auth/logout` → `204`, `GET /me`
  после logout → `401 application/problem+json`. **Одноразовый аккаунт** `e2s2-probe-…@example.com`
  (создан тут же): `register` → `200` + `TokenPair` (`tokenType: Bearer`), `login` → `200`,
  `me` → `200` (+`id`), refresh с тем же `requestId` → `200`/`200` и та же пара,
  replay с **другим** `requestId` → `409 TOKEN_REUSE_DETECTED` (семейство отозвано; последующий
  `me` → `401`, logout → `204`), `GET /me` без токена → `401 application/problem+json`,
  `code: UNAUTHORIZED`. Destructive-проба выполнена **только** на одноразовом аккаунте; бага с
  `422` на первом прогоне не было — она возникала из-за `requestId` не в формате ULID (проба
  использовала GUID) и подтвердила, что сервер валидирует `requestId`.
- [x] **AC11** — `npm run ci` → 0; тестов 295 в 25 файлах (80 новых в 5 файлах), сеть в тестах
  запрещена (`FakeTransport`, падающий `fetch`), рендера нет. `entities/session` и `features/auth` —
  непустые срезы с публичным API и реальными потребителями: `app/_layout.tsx`, `src/pages/sign-in`,
  `src/pages/notes-list`.

### Проверено (коды возврата)

```text
npx tsc --noEmit             -> 0
npx oxlint                   -> 0   (0 warnings, 0 errors, 115 файлов, 97 правил)
npx steiger ./src            -> 0   (No problems found!)
npx vitest run               -> 0   (25 файлов, 295 тестов; новых — 80 в 5 файлах)
npm run ci                   -> 0
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 -> 0 (BUILD SUCCESSFUL)
adb install -r app\build\outputs\apk\release\app-release.apk        -> 0 (Success)
```

Grep-AC (эквиваленты `rg` через `Select-String`):

```text
expo-secure-store                              -> 1 файл: src/shared/lib/session/vault/secureStoreVault.ts
pages + shared/lib                             -> 0 совпадений
console.(log|info|warn|error|debug) в src/app  -> 0 совпадений
(INSERT|UPDATE|SELECT|DELETE) рядом с токенами -> 0 совпадений
yjs_updates                                    -> 0 совпадений
signOut                                        -> features/auth (кнопка), entities/session (реэкспорт), движок, тесты
```

### Решения

1. **Auth-методы добавлены в `shared/api/client.ts`** (`register`, `login`, `refresh`, `logout`,
   `getCurrentUser`), а не в новый HTTP-клиент. Иначе пришлось бы второй раз реализовать заголовки,
   разбор `application/problem+json` и `401`-логику. Для `login`/`register`/`refresh` клиент
   вызывается с `authenticated: false, reauthorize: false`: у них ещё нет сессии, и `401` там —
   отказ в учётных данных, а не истёкший access-токен (иначе неверный пароль запускал бы refresh).
   `logout` идёт с `reauthorize: false`: сессия уже недействительна, обновлять её нечего.
2. **Gate — `Stack.Protected`, а не `<Redirect>` в layout.** `<Redirect>` — это навигация, а layout
   находится над навигатором и не имеет navigation-контекста; редирект на первом кадре — это
   `Attempted to navigate before mounting the Root Layout`. `Protected` не навигирует, а не даёт
   маршруту существовать, поэтому вспышки экрана входа нет по построению (AC8).
3. **Подтверждение выхода — встроенное, не `Alert`.** AC6 требует подтверждения, но системный диалог
   не виден на скриншоте и зависит от координат; двухшаговая кнопка («Выйти» → «Выйти»/«Отмена»)
   проверяется на устройстве детерминированно.
4. **Пароль стирается в момент отправки** (буквальное требование AC7). Следствие: после неудачного
   входа пароль нужно ввести заново. Альтернатива «стирать только после успеха» нарушила бы AC7,
   поэтому поведение зафиксировано тестом `sign-in clears the password as soon as the request is sent`;
   UX-вопрос вынесен в «Открытые вопросы».
5. **`expo-secure-store` подключён ленивым `import()` внутри адаптера.** Это оставляет его импорт в
   одном модуле (AC4), но не ломает Node-тесты движка: нативный модуль не исполняется при загрузке
   графа, а на устройстве инициализируется при первом обращении. Настройки по умолчанию не
   переопределяются (без биометрии/`requireAuthentication`, AD-37).
6. **`applyInEpoch` передаёт задаче «scoped driver»**: вложенный `withExclusiveTransaction`
   (его открывает репозиторий вроде `insertMany`) исполняется в уже открытой транзакции, а не
   начинает вторую. Без этого запись через репозиторий внутри epoch-транзакции падала бы на
   вложенном `BEGIN`.
7. **Успешный refresh сам по себе переводит в `AUTHENTICATED`** (в том числе из `DEGRADED`, AC1),
   даже если `GET /me` ещё не ответил: принципал подставляется прежний, а `/me` его уточняет.
8. **`refreshAccess` при отсутствии refresh-токена** бросает `SessionUnavailableError` и переводит
   сессию в `LOGGED_OUT` — без сетевого запроса и без wipe.
9. **Новый срез `shared/lib/core` с публичным API** (`index.ts`): ULID — чистая утилита, но Steiger
   требует публичный API у любого top-level каталога `shared/lib`. Экспорт только `createUlid*`,
   `ULID_LENGTH` и типы.
10. **`SqlValue` добавлен в публичный API `shared/lib/storage`** (только тип): scoped driver в
    `applyInEpoch` реализует `SqlDriver`, и его сигнатуры должны ссылаться на тот же тип, а не на
    копию.
11. **`requestId` — свой ULID** (`shared/lib/core/ulid.ts`): 48-битное время + 80 случайных бит,
    монотонность в пределах ms, `crypto.getRandomValues` при наличии, иначе fallback
    (`Math.random` + счётчик + время). Fallback не криптостоек — принятый риск (защита от replay
    серверная), зафиксирован в `epics.md` и здесь.
12. **Тесты движка идут через настоящий клиент + `FakeTransport`**, а не через мок `SessionApi`:
    так проверяется вся цепочка `401 → single-flight → повтор`, включая заголовки и тела.
13. **Экран списка получил `SessionNotice` и `SignOutButton`** (AC11 требует реальных потребителей
    `entities/session`; AC9 требует нажать logout на устройстве). Финальная подача шапки — E2-S7.
14. **Ревью выполнено инлайном** тремя линзами (blind hunter, edge cases, verification gaps):
    на этой глубине делегирования субагенты недоступны.

### Отклонения

1. **`src/shared/api/client.ts`, `types.ts`, `endpoints.ts`, `index.ts` изменены**, хотя в «Файлы/
   пути» указан только `shared/lib/session/api.ts`. Без методов auth клиент не умеет ни входить, ни
   обновлять пару; расширение — часть «сессия через `shared/api`», а не отдельная фича. Существующий
   `getNoteContent` не изменился, его 19 тестов зелёные.
2. **Добавлен `src/shared/lib/core/index.ts`** — публичный API среза (требование Steiger).
3. **`src/shared/lib/storage/index.ts`** экспортирует тип `SqlValue` (см. «Решения», п. 10).
4. **`src/pages/notes-list/ui/NotesListPage.tsx` изменён**: добавлены `SessionNotice` и
   `SignOutButton`; шапка перестроена в две строки, чтобы подтверждение выхода не наезжало на
   заголовок. Само чтение списка не изменилось.
5. **`shared/ui/input` добавлен** (обёртка над `heroui-native/input`) — этого требует UI-инпут и
   AD-52: экран не имеет права импортировать кит. В маппинге токенов нет `--field`/
   `--field-placeholder`, поэтому кит вызывается с `background={null}`, фон/рамка/текст — классы
   `bg-surface`/`border-border`/`text-text`, подсказка — `placeholderColorClassName="text-text-muted"`.
   Проверено на устройстве: поле читаемо в тёмной теме, подсказка видна.
6. **`src/entities/session/model/types.ts`** добавляет к снимку два производных флага
   (`isAuthenticated`, `needsSignIn`) — UI не должен сам переводить состояния в решения о маршруте.
7. **Сгенерированный `.expo/types/router.d.ts` пришлось обновить вручную** (добавлен `/sign-in`):
   `expo start` в этой среде не может запуститься (`Port … is unavailable` на любом порту, даже
   свободном), а `expo export` типы не перегенерирует. Файл в `.gitignore` и не коммитится; на
   чистом checkout без `.expo/types` типы маршрутов не строгие, и `tsc` проходит без правки.
8. **`adb shell input text` не умеет вводить текст при открытой клавиатуре поверх полей** — ввод
   делался по шагам с одним `keyevent 4` (закрыть клавиатуру) между полями; на поведение приложения
   это не влияет, но зафиксировано как методика проверки.
9. **Приёмочный аккаунт по AC10 был разлогинен** своим же `POST /auth/logout` (разрешённый
   неразрушающий вызов): его семейство токенов отозвано, но парольный вход работает — следующая
   приёмка эпика входит заново. Destructive-replay на нём не выполнялся.

### Открытые вопросы

- **Пароль стирается до ответа сервера** (AC7). После `401` пользователь вводит пароль заново. Если
  S7 будет требовать «повторить попытку в один тап», придётся либо менять AC7, либо держать пароль
  в ref (не в состоянии React) — это решение уровня стори, а не самовольная правка.
- **`/providers` остаётся маршрутом вне gate.** `app/providers/index.tsx` существует с Epic 1 и
  регистрируется Expo Router как `/providers` (без default export); `Stack.Protected` его не
  закрывает. Это pre-existing дефект маршрутизации, не внесённый этой стори; лечится переносом
  провайдеров из `app/` или явным `<Stack.Screen name="providers">`, но это правка Epic 1-скоупа.
- **`refresh` по таймеру не делается** (вне объёма): access-токен обновляется только по `401` и на
  холодном старте. Если сервер начнёт отдавать очень короткие access-токены, понадобится решение
  о proactive refresh.
- **`GET /me` после успешного refresh при `401`** вызывает вторую попытку refresh (клиент разрешает
  один reauth на запрос). Сценарий маловероятен (свежая пара отвергнута), поведение ограничено
  одним повтором и заканчивается `REJECTED`; отдельного теста на двойной refresh нет.
- **`SessionNotice` говорит «изменения недоступны»**, хотя редактирования в этой сборке ещё нет;
  текст станет буквально верным в E2-S4+, при переработке баннера в S7 его стоит перечитать.
- **Приёмочный аккаунт остаётся без активной сессии** до первой приёмки E2-S8 (см. «Отклонения», п. 9).

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя линзами (blind hunter, edge cases, verification
gaps): субагенты на этой глубине делегирования недоступны (см. «Решения», п. 14). Проверка велась
по диффу от `cb8fe2c` (untracked включены) и по поведению на устройстве.

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | blind | Успешный refresh не переводил `DEGRADED` → `AUTHENTICATED` (AC1) | high | patch: `dispatch({ type: 'refreshed', … })` после ротации + тест |
| 2 | edge | `applyInEpoch` открывал транзакцию, а `insertMany` внутри открывал вторую (`BEGIN` в `BEGIN`) | high | patch: scoped driver, вложенная транзакция исполняется в текущей |
| 3 | blind | `<Redirect>` в корневом layout навигирует до монтирования навигатора | high | patch: gate на `Stack.Protected` |
| 4 | edge | `401` от `login` мог запустить refresh и «обновить» несуществующую сессию | high | patch: `reauthorize: false` для auth-эндпоинтов + тест |
| 5 | edge | Подтверждение выхода наезжало на заголовок списка | medium | patch: шапка в две строки + повторная проверка на устройстве |
| 6 | verification | «Токенов нет в SQL/URL» проверялось только grep-ом | medium | patch: тест с перехватом `console.*` и проверкой URL/строк БД |
| 7 | edge | Смена поколения **во время** задачи внутри транзакции оставляла бы коммит | medium | patch: повторная проверка после задачи + откат через `StaleEpochError` |
| 8 | edge | `crypto.getRandomValues` может отсутствовать в Hermes | medium | принято: fallback + риск зафиксирован; тесты с инъекцией |
| 9 | verification | Устройство: wipe подтверждён по «Всего: 0», а не чтением файла БД | low | принято: release не debuggable, `run-as` недоступен; поведение видно в UI |
| 10 | blind | `/providers` вне gate | low | открытый вопрос: pre-existing маршрут Epic 1 |
| 11 | edge | `GET /me` 401 после refresh → второй refresh | low | принято: один reauth на запрос, финал — `REJECTED` |
| 12 | edge | Часы назад → `requestId` переиспользуется дольше окна | low | принято: безопасное направление (сервер отзовёт семейство, а не примет replay) |

