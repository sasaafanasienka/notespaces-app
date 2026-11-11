---
story: E2-S2
epic: 2
title: "Сессия — четыре состояния, SecureStore, single-flight refresh, epoch, вход/регистрация и session gate"
status: drafted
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

- [ ] `shared/lib/core/ulid.ts`: 26 символов Crockford, время + 80 случайных бит, монотонность в одной мс, инъектируемый источник (`crypto.getRandomValues` при наличии, иначе fallback), тесты формата/монотонности/уникальности 10 000 за одну мс.
- [ ] `machine.ts`: четыре состояния + фаза `restoring`, чистые переходы, тесты таблицы.
- [ ] `controller.ts`: bootstrap, single-flight refresh, окно `requestId`, `epoch`, отбрасывание ответов старого поколения, logout + wipe.
- [ ] `vault/secureStoreVault.ts` + `vault/types.ts`; in-memory vault для тестов.
- [ ] `api.ts`: register/login/refresh/logout/me через `shared/api` (E2-S1), типизированные ошибки.
- [ ] `entities/session`: `useSession`/`useSessionStatus` (`useSyncExternalStore` над движком), `SessionNotice` для `DEGRADED`.
- [ ] `features/auth`: чистое ядро формы (валидация, состояния, маппинг ошибок) + `SignInForm` + `SignOutButton`.
- [ ] `pages/sign-in` + `app/sign-in.tsx` + gate в `app/_layout.tsx` (заставка, редиректы, отсутствие вспышки).
- [ ] Тесты: состояния, single-flight (1 refresh на N 401), трассы `refresh` из фикстур, `epoch`, wipe, маппинг ошибок формы, ULID.
- [ ] Пересборка release x86_64 + установка APK + устройство (AC9), staging-probe на одноразовом аккаунте (AC10, destructive replay — только там).
- [ ] Отчёт по стори: что сделано, чем проверено, отклонения (в т. ч. отсутствие `crypto.getRandomValues`), вопросы; коммит `feat(E2-S2): …`.
