# Epic 2 — отчёт о нарезке (Authorized content bootstrap)

**Проект:** notespaces-app. **Эпик:** 2. **Дата:** 2026-11-11. **Baseline:** `8659389` (`chore(E2-prep): pin contract release 1.1.0 and staging build config`; родитель — `7a3a7ba`, закрытие Epic 1).
**Скилл:** `bmad-create-epics-and-stories` (шаги 1–4, автономный прогон). **Документ эпика:** `_bmad-output/planning-artifacts/epic-2/epics.md` (`status: final`).
**Стори:** `_bmad-output/implementation-artifacts/epic-2/stories/E2-S1…S8`.
**Код не менялся:** ни `src/`, ни `app/`, ни `package.json`, ни конфиги. Созданы только три группы markdown-файлов.

## 1. Что прочитано (входы)

| Документ | Роль в нарезке |
| --- | --- |
| `_bmad-output/planning-artifacts/epic-2/PRD.md` | главный вход: объём варианта A, требования R1/R2/R5/R8/R14/R9-частично, non-goals, ограничения, AC эпика |
| `ARCHITECTURE-SPINE.md` (AD-24…AD-55) | источник истины: при расхождении побеждает spine; отдельно AD-24, 25, 26, 35, 36, 37, 38, 41, 43, 45, 47, 50, 51, 52, 53, 54, 55 |
| `ARCHITECTURE-RATIONALE.md` | причины решений (три владельца состояния, почему не TanStack Query, цена `304`, бюджет как часть архитектуры) |
| `OPEN-QUESTIONS.md` | Q-1 закрыт (AD-54), Q-2 закрыт (TS 7.0.2), Q-3 закрыт (AD-55), Q-4 отложен до web/PWA — не блокирует |
| `epic-1-final-report.md`, `measurements.md` | методика замеров (стенд, release, n ≥ 5, медиана/p90, `gfxinfo`), числа Epic 1 (654 мс холодный старт, 0 % кадров > 33 мс на аппаратном GPU) |
| `stories/E1-S6-notes-list-screen.md` | эталон формата стори: front matter, AC Given/When/Then, «Файлы/пути», «Проверка», «Вне объёма», «Ссылки на AD» |
| `notespaces-backend/contracts/releases/1.1.0/openapi.yaml` | Auth, Workspaces, Notes, NoteContent: схемы `TokenPair`, `User`, `Workspace`, `Note`, `NoteContent`, `Problem`, `Page`; ETag-паттерн, `429`/`503`, `If-None-Match` (weak comparison) |
| `notespaces-backend/contracts/fixtures.yaml` + клиентский пин `contracts/fixtures.yaml` | `noteContentBootstrap` (base64 RFC 4648 §4, ETag-векторы, `conditional`, `denialMatrix`, лимиты), `yjsSchema`, `refresh.traces` |
| `contracts/generated/openapi.d.ts` | сгенерированные типы (`components`, `operations`), запрет ручных правок |
| `notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md` | родительские R1–R15 и границы v1 |
| Код: `app/`, `src/entities/note`, `src/shared/lib/storage`, `src/shared/config`, `src/shared/ui`, `package.json`, `vitest.config.ts`, `steiger.config.ts`, `tsconfig.json` | фактические пути, ограничения тестовой среды (нет рендерера, алиас `@`, `include: src/**/*.test.ts`), существующие границы Steiger |

Дополнительно проверено вживую: staging отвечает `GET /v1/me` без токена → `401` + `application/problem+json` (2026-11-11). Пиновые фикстуры: `contracts/fixtures.yaml`, sha256 `521dfc3d116940edec5d9823f833039f2e4f20b35f22000ec959cdfb1ca3ff0a`; проверка пина — в `contractPin.test.ts`.

**Меню скилла.** Пользователя в сессии нет, поэтому на всех интерактивных шагах выбран автономный путь: шаг 1 — «C» (производный PRD принят как вход, UX-контракта нет — не блокироваться), шаг 2 — «C» (один эпик, расширение не проектируется), шаг 3 — «C» (8 стори), шаг 4 — «C» (валидация пройдена, `status: final`). `bmad-help` не вызывался (интерактивен), продвинутая элицитация и party mode не запускались (нет участников) — как и в Epic 1.

## 2. Список стори и порядок

| № | Файл стори | Цель одной строкой | Зависит от |
| --- | --- | --- | --- |
| E2-S1 | `stories/E2-S1-foundation-contract-config-api-client.md` | Контракт 1.1.0, конфиг лимитов, типизированный `shared/api`, миграция v2 `yjs_snapshot`, BLOB, тест-инфраструктура без сети | — |
| E2-S2 | `stories/E2-S2-session-sign-in-and-gate.md` | Четыре состояния сессии, SecureStore, single-flight refresh, `epoch`, вход/регистрация, gate; пересборка release x86_64 | S1 |
| E2-S3 | `stories/E2-S3-workspace-and-notes-projection.md` | `PERSONAL` workspace, постраничная выгрузка, `upsertMany` с сохранением `title`, удаление `DEFAULT_WORKSPACE_ID` | S2 |
| E2-S4 | `stories/E2-S4-content-bootstrap-and-title.md` | Канонический base64, `Y.Doc`, ETag/304, generation/schema guard, `title` 300 мс | S1, S3 |
| E2-S5 | `stories/E2-S5-prefetch-window.md` | Окно, 2 (max 4) параллельных, ≤10/с, 12 MiB, ≤512 KiB, отмена, пауза, замеры | S4 |
| E2-S6 | `stories/E2-S6-content-budget-and-eviction.md` | Бюджет 64 MiB, LRU, защищённые строки, «нет кандидатов → prefetch стоп», замеры | S4, S5 |
| E2-S7 | `stories/E2-S7-notes-list-ui-and-offline-states.md` | Реальная проекция, заголовки, пометка «контент не загружен», состояния, sign-out, офлайн | S3, S5, S6 |
| E2-S8 | `stories/E2-S8-epic-acceptance.md` | Сквозные сценарии staging/эмулятор, матрица ошибок и сессии, границы, сводные числа, отчёт | S1–S7 |

Порядок: `S1 → S2 → S3 → S4 → {S5 → S6, S7} → S8`. Сессия раньше проекции, потому что без `Authorization: Bearer` не существует ни одного защищённого чтения; вытеснение после prefetch, потому что без prefetch нечего вытеснять; экран после бюджета, потому что до него пометка «контент не загружен» не имеет проверяемого смысла. Forward-зависимостей нет.

## 3. Решения, которые требовались заданием (7 пунктов)

### 3.1 Где живёт session gate и как `pages` получает состояние сессии

**Решение.** Движок — `shared/lib/session` (состояния, refresh, `epoch`, vault). Читающий срез — **`entities/session`** (непустой: `useSession`, `useSessionStatus`, `SessionNotice`). Действия — **`features/auth`** (непустой: `SignInForm` с чистым ядром `signInState.ts`, `SignOutButton`). Сам **gate — в `app/_layout.tsx`**: он выбирает между заставкой (`restoring`), `/sign-in` (`LOGGED_OUT`, `REJECTED`) и стеком (`AUTHENTICATED`, `DEGRADED`).

**Почему не «gate в `entities`».** Gate — решение о маршруте, а маршруты принадлежат `app` (AD-50). Компонент-«редиректор» внутри сущности затащил бы `expo-router` в `entities`, то есть в модель, которая должна знать только состояние.

**Почему не «gate в `app/providers`».** Провайдер не решает, какой маршрут показать: он оборачивает дерево. Гейт — это чтение состояния до первого кадра и выбор ветки, то есть часть layout-а, а не контекста.

**Как `pages` получает состояние, если AD-50 запрещает `pages → shared/lib`.** `pages` импортирует `@/entities/session` (направление вниз разрешено) и `@/features/auth`; `shared/lib/session` остаётся внутренним для сущности и фичи. Steiger-правило `local/pages-no-shared-lib` и grep в AC это проверяют.

**Почему срезы не пустые.** `entities/session` — единственный потребитель движка на чтение (баннер `DEGRADED` нужен и списку, и экрану входа); `features/auth` — единственное место пользовательских действий над сессией (вход, регистрация, выход), поэтому оба среза имеют реального потребителя и тесты, а не «папку на будущее».

**Провайдер сессии не вводится.** Движок — модульный синглтон (как `openAppDatabase` в Epic 1), хук подписывается через `useSyncExternalStore`. Это меньше кода и не создаёт второго владельца состояния (AD-41).

### 3.2 Где живут prefetch и бюджет/вытеснение и кто их вызывает

**Решение.** Один движок — **`shared/lib/content`**, внутри разделённый на модули: `codec/`, `document/`, `title/`, `snapshot/`, `prefetch/`, `budget/`. Публичный API (`index.ts`) — минимальный: запуск окна/очереди, `enforceContentBudget`, `getContentDiagnostics`. Вызывающий слой — **`entities/note`**: `useNoteContent` и `useNoteContentPrefetch(visibleIds)`. Страница передаёт только видимые id и не знает про движок.

**Почему не отдельный `shared/lib/prefetch`.** Prefetch пишет `yjs_snapshot`, бюджет читает и удаляет те же строки в **той же** транзакции (AD-55: пересчёт объёма в той же транзакции после записи). Два среза — два владельца одной таблицы и неизбежное окно рассинхронизации; AD-54/AD-55 прямо относят обе функции к `content/` + `storage/`.

**Почему не «бюджет в `shared/lib/storage`».** Политика вытеснения — про контент (generation, ETag, защита неотправленных апдейтов), а не про проекцию; хранение в `storage` сделало бы движок хранилища знающим о Yjs.

**Почему экран не вызывает движок напрямую.** AD-50: `pages` не импортируют `shared/lib`. Публичный API `entities/note` — единственная дверь; это же даёт тестам точку подмены.

### 3.3 Где живёт канонический base64 и как проверяется каноничность

**Решение.** `shared/lib/content/codec/base64.ts` — свой кодек (RFC 4648 §4, padded): алфавит `A–Z a–z 0–9 + /`, длина кратна 4, `=` только в конце и в правильном количестве, ненулевые хвостовые биты отвергаются. Декодер строгий (отвергает `base64url`, пробелы, отсутствующий паддинг, длину 4n+1), энкодер всегда выдаёт каноническую форму.

**Как проверяется на фикстурах.** Тест читает пиновый `contracts/fixtures.yaml` **построчно** (YAML-библиотеки в стеке нет) и: (а) декодирует `updateBase64`/`stateVectorBase64` пустых TEXT и CHECKLIST документов и сверяет с hex-векторами `yjsSchema`; (б) проверяет `stateVectorBase64 === 'AQEC'` для `01 01 02`; (в) независимо пересчитывает все четыре ETag-вектора (`sha256(domain‖0x00‖noteId‖0x00‖generation‖0x00‖stateVectorBytes)` → base64url без паддинга → 50 символов) и сверяет с файлом; (г) прогоняет `conditional`-матрицу как таблицу ожидаемых статусов на фейковом транспорте; (д) на случайных байтах сверяет энкодер с `lib0/buffer.toBase64` (lib0 0.2.120 — оракул, не источник истины).

**Про fingerprint из шапки `openapi.d.ts`.** Генераторный `fixtures.yaml=<hash>` не воспроизводим (ни рабочая копия backend-а, ни байты коммита не дают это значение), поэтому пин держится на клиентской копии `contracts/fixtures.yaml` (sha256 `521dfc3d…`) и её проверке в `contractPin.test.ts`; стори E2-S1 не дублирует эту проверку, а опирается на неё.

### 3.4 Как `upsert` проекции меняет `notesRepository` и как уживается с `insertMany` сида

**Решение.** Добавляется **новая** функция `upsertMany(driver, notes)` с `ON CONFLICT(id) DO UPDATE SET workspace_id, type, lifecycle, note_generation, version, raw_json, updated_at` — без `title`. Существующий `insertMany` (`DO NOTHING`) остаётся нетронутым и продолжает обслуживать dev-сид.

**Почему не «переписать `insertMany` в upsert».** Разные намерения: сид обязан быть идемпотентным и не перетирать уже записанное (его тест это фиксирует), синхронизация обязана сходиться к серверу. Одна функция с флагом-режимом сделала бы поведение неявным и сломала бы либо тест сида, либо сходимость.

**Почему `title` не в SET.** AD-26: единственный писатель заголовка — контентный слой. Если бы upsert писал `title`, сервер (который заголовка не знает) стирал бы его на каждом обновлении — это ровно тот класс дефекта, от которого защищает AD-26. Тест «upsert не трогает title» — обязательный.

**Совместимость.** Обе функции в одном файле, публичный API `shared/lib/storage` расширяется одним экспортом `upsertMany`; ни одна из трёх существующих функций (`listByWorkspace`, `count`, `insertMany`) не меняет сигнатуру, тесты Epic 1 остаются зелёными.

### 3.5 Как генерируется `requestId` (ULID) без новых зависимостей

**Решение.** `shared/lib/core/ulid.ts` — свой генератор: 48-битная метка времени (мс) + 80 случайных бит в Crockford base32 (26 символов, без `I/L/O/U`), монотонность в пределах одной миллисекунды (инкремент младшей части), инъектируемый источник случайности.

**Источник случайности.** `globalThis.crypto.getRandomValues`, если он есть в runtime; иначе fallback: счётчик + `Date.now()` + `Math.random()`. Полифил `react-native-get-random-values` **не добавляется** (не входит в разрешённые зависимости), а `ulid`-пакет тоже запрещён.

**Принятый риск.** Fallback не криптостоек. Для `requestId` refresh это приемлемо: уникальность и монотонность — обязательны, а защита от replay — серверная (семейство токенов и 30-секундное окно). Риск записан в отчёт стори и в `epics.md`; если появится требование криптостойких ID — это отдельное решение о зависимостях.

**Как используется.** `requestId` создаётся один раз на попытку refresh и повторяется только внутри 30-секундного окна; смена id, повтор вне окна и replay дают `REJECTED` без ретрая (трассы фикстуры `refresh` — обязательный тест).

### 3.6 Пауза prefetch в background без `NetInfo` и отмена при уходе с экрана

**Решение.** `AppState` (react-native) читается через **инъектируемый адаптер** `AppStateLike` (`currentState` + `addEventListener`). `active` → очередь работает; `background`/`inactive` → пауза: новые запросы не начинаются, in-flight прерываются `AbortSignal`. Возврат в `active` возобновляет очередь с текущим окном.

**Почему не `NetInfo`.** Его нет в закреплённом стеке, и добавлять его нельзя. Сеть в этом эпике распознаётся по отказу запроса (retry с jitter) и по состоянию сессии (`DEGRADED` → prefetch не начинается, потому что access-токен не обновлён).

**Отмена при уходе с экрана.** Каждый экранный монтаж создаёт scope: `entities/note` передаёт в движок `AbortSignal` области, при размонтировании область отменяется — in-flight запросы прерываются, ответы не применяются, снапшоты не пишутся, очередь очищается. Тест проверяет, что после отмены не осталось ни одного применённого обновления.

**Почему в фоне именно прерывание, а не «доиграть».** Ответ, полученный в фоне, всё равно может быть потерян системой при убийстве процесса, а держать сокет/запрос в фоне — против AD-47/AD-54 (пауза, а не фоновая работа).

### 3.7 Что делать с `app/dev-seed.tsx` и `DEFAULT_WORKSPACE_ID`

**Решение.**
- `DEFAULT_WORKSPACE_ID` **удаляется** в E2-S3 вместе с константой в `entities/note/model/types.ts`. `useNotesList` получает `workspaceId` обязательным входом (`string | null`; `null` — пустое состояние без обращения к базе). Источник id — `entities/workspace` (`useActiveWorkspace()`), который резолвит `PERSONAL` из сессии. Константа-дубль `seed-workspace-a` остаётся только в dev-сиде и в его тестах.
- `app/dev-seed.tsx` **остаётся** debug-only маршрутом (`__DEV__`-гард уже есть) и **перестаёт быть источником истины для списка**: он пишет в `seed-workspace-a`, который не совпадает с личным workspace пользователя, поэтому в реальном списке сид не появляется. В тексте экрана добавляется одна строка «сид не участвует в реальном списке», поведение и гард не меняются.
- Почему не «наполнять сидом реальный workspace»: это записало бы синтетические строки в staging-workspace пользователя и создало бы ложные данные там, где проверяется сходимость с сервером.

**Последствие.** После входа пустой личный workspace показывает честное пустое состояние, а не 1000 сидовых заметок; для замеров Epic 1 (1000 строк) остаётся прежний debug-сид. Это осознанная смена поведения, зафиксированная в E2-S3 (AC5) и в отчёте.

### 3.8 Дополнительно: BLOB, staging-методика и пересборка

Три ограничения, найденные при чтении кода и среды, зафиксированы прямо в AC:

1. **`SqlValue` расширяется до `Uint8Array`** (E2-S1, AC9). `yjs_snapshot.state` — BLOB; `length(state)` в байтах — основа учёта AD-55. `state` в base64 **не** хранится: это исказило бы учёт и добавило 33 % объёма.
2. **HTTP-пробы — только `System.Net.Http.HttpClient`** с `TryAddWithoutValidation`: `curl.exe` в этой среде теряет кавычки в `If-None-Match`, сервер игнорирует валидатор и отвечает `200` — это выглядит как «304 сломан» (E2-S4 AC8, E2-S8 AC2, приложение C в `epics.md`).
3. **Пересборка release x86_64 обязательна** в стори, где появляется `expo-secure-store` (E2-S2 AC9), и в сценариях E2-S7/E2-S8: старый APK не содержит нативного модуля, и AC на устройстве невыполним.

## 4. Карта «требование PRD → стори»

| Требование PRD | Стори | Где именно проверяется |
| --- | --- | --- |
| R1 — Password authentication | E2-S2 (основное), E2-S8 (матрица) | AC1–AC6, AC9–AC10 у S2; AC4 у S8 |
| R2 — Personal workspace | E2-S3, E2-S7 | AC1–AC2 у S3; AC1 у S7 |
| R5 — Text notes (read path, заголовок из Yjs) | E2-S4, E2-S5, E2-S7 | AC1–AC8 у S4; AC5 у S5; AC2 у S7 |
| R8 — Offline notes (read path) | E2-S2, E2-S3, E2-S7, E2-S8 | AC2/AC6 у S2; AC6–AC7 у S3; AC6 у S7; AC3 у S8 |
| R14 — Contract | E2-S1, E2-S8 | AC1, AC4, AC11 у S1; AC2/AC7 у S8 |
| R9 (частично) — content convergence substrate | E2-S4, E2-S6 | AC4 (generation/schema) у S4; AC3/AC5 у S6 |
| PRD §3.1 контракт + API-клиент | E2-S1 | AC1–AC7 |
| PRD §3.2 сессия | E2-S2 | AC1–AC11 |
| PRD §3.3 workspace и проекция | E2-S3 | AC1–AC8 |
| PRD §3.4 контент и заголовок | E2-S4 | AC1–AC8 |
| PRD §3.5 prefetch окном | E2-S5 | AC1–AC9 |
| PRD §3.6 бюджет и вытеснение | E2-S6 | AC1–AC9 |
| PRD §3.7 UI | E2-S2 (вход/gate), E2-S7 (список, состояния, sign-out, пометка) | AC7–AC8 у S2; AC1–AC9 у S7 |
| PRD §3.8 тесты и приёмка | E2-S1 (инфраструктура), S2–S7 (тесты в каждой), E2-S8 (сводная приёмка) | AC10 у S1; AC у каждой стори; AC1–AC10 у S8 |
| PRD §7 AC1–AC8 эпика | E2-S8 (сводно), по частям — S2…S7 | AC1–AC10 у S8 |

## 5. Что сознательно НЕ вошло

- **Realtime:** WebSocket, тикеты, `src/protocol/`, `yjs_updates`, компакция по durable state vector, awareness (следующий эпик; Q-4).
- **Редактор:** WebView, ProseMirror, `y-prosemirror`, схема на границе (AD-43) в части правок, лимит документа как UX-предел.
- **Sync:** `sync/push`, `sync/pull`, change feed, курсор, `authorization_generation`, outbox, `commandId`, `Idempotency-Key` для мутаций заметок.
- **Заметки:** создание, удаление, восстановление, tombstone, retention, корзина.
- **Checklist и расписание:** тип `CHECKLIST` только отображается в строке; поведение, `checked`, recurrence, occurrence — нет.
- **Shared workspace и приглашения** (R3/R4), поиск, вложения, push-уведомления, E2EE, Sentry, локализация, доступность.
- **TanStack Query и любой клиентский кэш HTTP** (AD-51).
- **Пустые срезы** `widgets`/`features`/`entities`: появляются только `entities/session`, `entities/workspace`, `features/auth` — все с потребителем.
- **Dev-инструмент `/dev-content`** — не продуктовая поверхность: debug-only маршрут диагностики (по образцу `/dev-seed`), без него AC по счётчикам prefetch и бюджету на устройстве нечем проверить (Sentry в эпик не входит).

## 6. Отклонения от PRD и решения по расхождениям

1. **PRD не называет, где живёт gate, prefetch и бюджет.** Расхождением не является: PRD задаёт поведение, AD-50/AD-54/AD-55 — место. Решения — §3.1, §3.2. При расхождении PRD и spine побеждает spine (записано в самом PRD).
2. **PRD §7.1 «после перезапуска сессия восстанавливается (refresh single-flight)»** уточнено: восстановление идёт всегда через refresh, а при сетевом отказе — `DEGRADED`; это AD-36 и это же закрывает AC4 эпика.
3. **PRD §3.3 «полное обновление проекции при входе/foreground»** уточнено: обновление — single-flight, при `DEGRADED` не начинается, а строки, удалённые на сервере, локально не удаляются (нет change feed). Это ограничение эпика, а не PRD; зафиксировано в E2-S3 AC8 и в рисках.
4. **PRD §3.5 «повторно скачанное не тянется»** уточнено до двух проверяемых правил: внутри сессии — 0 запросов для уже скачанной заметки; после foreground — один запрос с `If-None-Match` и `304` без применения. Иначе AC нечем измерить.
5. **AD-37 «все локальные строки привязаны к userId»** реализуется в этом эпике через `workspace_id` личного workspace + полный wipe при logout/смене пользователя. Колонка `user_id` не вводится: мультипользовательского режима без wipe в эпике нет. Записано как граница (Приложение B в `epics.md`).
6. **AD-55 защита `acked = 0`/`quarantined = 1`** реализуется условным запросом с проверкой `sqlite_master` (в эпике нет `yjs_updates`), а карантин generation/schema не персистится, а живёт как состояние контента. Это следствие запрета создавать `yjs_updates` до realtime-эпика, зафиксировано в E2-S4/E2-S6 и в рисках.
7. **Отклонение Epic 1 сохраняется:** Node 22.23.4 в среде против Node 24.x в spine; все гейты на 22 зелёные, runtime среды в этом эпике не меняется.
8. **Замеры Epic 2 частично в vitest** (prefetch, бюджет), а не только на устройстве: синтетические данные (1000 заметок, 100 MiB) воспроизводимее и не зависят от засеянного объёма staging; на устройстве снимается то, что требует нативного runtime (холодный старт, офлайн, счётчики диагностики).
9. **Destructive-проба refresh вынесена на одноразовый аккаунт.** Повтор `POST /auth/refresh` с другим `requestId` отзывает семейство токенов и делает приёмочный аккаунт непригодным (`401`/`409` на всех последующих вызовах). Поэтому: приёмочный аккаунт — только неразрушающие вызовы; replay — на аккаунте, созданном тут же (E2-S2 AC10, E2-S8 AC4, приложение C в `epics.md`).
10. **`contracts/fixtures.yaml` в клиенте** — пиновый артефакт (sha256 `521dfc3d…`), потому что генераторный fingerprint из шапки `openapi.d.ts` не воспроизводим. Тест транскрипции сверяется с этим файлом построчно, а не с fingerprint-ом.

## 7. Проверка «не шире PRD»

| Пункт PRD (входит) | Покрыт | Пункт PRD (не входит) | Не появился |
| --- | --- | --- | --- |
| Контракт + `shared/api` | E2-S1 | Realtime WebSocket, тикеты, `protocol/` | да (grep-AC в S8) |
| Сессия (register/login/refresh/logout/me, SecureStore, single-flight, состояния, epoch, wipe) | E2-S2 | Редактор/WebView, совместное редактирование | да |
| `GET /workspaces` → PERSONAL, постраничные заметки → upsert | E2-S3 | Outbox, `sync/push`/`sync/pull`, change feed | да |
| `shared/lib/content` (Y.Doc, GET content, ETag/304, title 300 мс, generation/schema, канонический base64) | E2-S4 | Создание/удаление/восстановление заметок | да |
| Миграция v2 `yjs_snapshot` | E2-S1 | Checklist, расписание/occurrence | да |
| Prefetch окном (2/4, ≤10/с, 12 MiB, ≤512 KiB, отмена, пауза) | E2-S5 | Shared workspace, приглашения | да |
| Бюджет/вытеснение AD-55 (64 MiB, LRU, защита) | E2-S6 | Поиск, вложения, push | да |
| UI (вход/регистрация, gate, список, состояния, sign-out, пометка) | E2-S2, E2-S7 | TanStack Query, Sentry, E2EE | да |
| Тесты и приёмка | S1–S8 | `yjs_updates` | да (grep-AC в S8) |

Проверено и обратное: ни одна стори не вводит зависимость сверх `expo-secure-store` 58.0.2, `yjs` 13.6.33, `lib0` 0.2.120; ни одна не создаёт таблицу, кроме `yjs_snapshot`; ни одна не добавляет экран, кроме `sign-in` и debug-диагностики; ни один AC не требует сети в `vitest`.

## 8. Открытые вопросы, которые нарезка не решает

1. **Q-4** (владелец пакета `protocol`) — realtime-эпик; в Epic 2 `src/protocol/` не создаётся.
2. **Локальное удаление строк, исчезнувших на сервере** — до change feed/`sync/pull`; поведение зафиксировано тестом (E2-S3 AC8).
3. **Бюджет 64 MiB** — стартовая оценка; после первых недель выставляется по реальному распределению размеров (AD-55, Q-3).
4. **Криптостойкость ULID** без `crypto.getRandomValues` (§3.5) — отдельное решение, если появится требование.
5. **`userId` в локальных строках** (AD-37) — не вводится (§6.5).
6. **Таймзона даты в строке списка** (AD-40) — устройственная; пересматривается с расписаниями.
7. **`app/providers` как маршрут Expo Router** — вопрос Epic 1, не менялся.

## 9. Файлы этого прохода

- `_bmad-output/planning-artifacts/epic-2/epics.md` — сводка эпика: requirements inventory, FR coverage map, сводная таблица стори со ссылками, порядок/зависимости, риски, приложения, validation summary (`status: final`).
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S1-foundation-contract-config-api-client.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S2-session-sign-in-and-gate.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S3-workspace-and-notes-projection.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S4-content-bootstrap-and-title.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S5-prefetch-window.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S6-content-budget-and-eviction.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S7-notes-list-ui-and-offline-states.md`
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S8-epic-acceptance.md`
- `_bmad-output/implementation-artifacts/epic-2/slicing-report.md` — этот файл.

Следующий шаг (не выполнялся): `bmad-sprint-planning` по `epic-2/epics.md`, затем по одному сборщику `bmad-build` на стори в порядке S1 → S2 → … → S8, с гейтами и коммитом `feat(E2-S<n>)` после каждой.
