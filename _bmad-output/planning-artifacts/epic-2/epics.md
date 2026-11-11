---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: 8659389
epic: 2
inputDocuments:
  - "_bmad-output/planning-artifacts/epic-2/PRD.md"                                                             # ПРОИЗВОДНЫЙ (derived: true) — вход этого прохода
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"  # источник истины по архитектуре
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-RATIONALE.md"
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/OPEN-QUESTIONS.md"
  - "_bmad-output/implementation-artifacts/epic-1-final-report.md"
  - "_bmad-output/implementation-artifacts/measurements.md"
  - "_bmad-output/implementation-artifacts/stories/E1-S6-notes-list-screen.md"                                   # эталон формата стори
  - "../notespaces-backend/contracts/releases/1.1.0/openapi.yaml"                                                # Auth, Workspaces, Notes, NoteContent
  - "contracts/fixtures.yaml"                                                                                    # пиновые фикстуры (sha256 521dfc3d…)
  - "../notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md"
note: >
  PRD.md в этом каталоге — производный артефакт Epic 2 (derived: true): он дистиллирует R1, R2, R5,
  R8, R14 и часть R9 из родительской инициативы и фиксирует вариант A (staging). При расхождении
  PRD с ARCHITECTURE-SPINE.md побеждает spine (AD-24…AD-55) — так записано и в самом PRD.
  Это сводка эпика: полные тексты стори (AC, файлы, проверка, вне объёма) живут в отдельных файлах
  `_bmad-output/implementation-artifacts/epic-2/stories/E2-S<N>-<slug>.md`, здесь — только таблица,
  одна строка цели и ссылка.
  UX-контракта (DESIGN.md/EXPERIENCE.md) в репозитории нет: UX-DR1…UX-DR3 выведены из PRD §7,
  AD-47 и AD-52/AD-53 и явно помечены как не-UX-спецификация.
---

# notespaces-app — Epic 2: Authorized content bootstrap

## Overview

Epic 1 закрыт до `7a3a7ba` (офлайн-список из SQLite, токены, HeroUI за `shared/ui`, гейты); HEAD `8659389` закрепил релиз контракта 1.1.0, staging-конфиг и пиновую копию фикстур. Epic 2 добавляет первый онлайн-вертикальный срез: вход на staging → личный workspace → реальные заметки → заголовки из скачанного Yjs-контента (AD-54) → офлайн-чтение после первого заполнения → бюджет и вытеснение контента (AD-55).

Нарезан **только Epic 2**: 8 стори, каждая проверяема отдельно, без forward-зависимостей. Realtime, редактор, outbox, sync, checklist, расписание, shared workspace и приглашения остаются за границей и в этом проходе не проектируются.

Источник истины по требованиям — производный `epic-2/PRD.md` + родительская инициатива; по архитектуре — `ARCHITECTURE-SPINE.md` (AD-24…AD-55).

## Requirements Inventory

### Functional Requirements

FR1 (= R1) — **Password authentication.** Регистрация и вход по email/паролю на staging; access 15 минут, ротируемый refresh; `requestId` для идемпотентного повтора, 30-секундное окно; single-flight refresh; `epoch` отбрасывает ответы старого поколения; logout только явный. → E2-S2, E2-S8.

FR2 (= R2) — **Personal workspace.** После входа найден ровно один `PERSONAL`/`READY` workspace; его `id` — источник списка; клиент не предлагает удаления/передачи/шаринга. → E2-S3, E2-S7.

FR5 (= R5, read path) — **Text notes: заголовок из контента.** `Note` не несёт `title`; заголовок выводится из `Y.Text` после bootstrap-GET `GET /notes/{id}/content`, с дебаунсом 300 мс (AD-26, AD-54); редактор и создание контента не входят. → E2-S4, E2-S5, E2-S7.

FR8 (= R8, read path) — **Offline notes: чтение.** После первого заполнения список и скачанные заголовки читаются из SQLite без сети; сетевой отказ refresh — `DEGRADED`, не logout; outbox и sync не входят. → E2-S2, E2-S3, E2-S7, E2-S8.

FR14 (= R14) — **Contract.** Пин 1.1.0, компиляция против `contracts/generated/openapi.d.ts`, никаких ручных переписываний; неизвестный `problem.code` и неизвестное значение enum — `Unsupported`. → E2-S1, E2-S8.

FR9 (= R9, частично) — **Content convergence substrate.** Применение полного Yjs-снапшота с проверкой `noteGeneration`/`schemaVersion`; несовпадение — отказ/read-only, не «исправление». Realtime-сходимость и компакция — следующий эпик. → E2-S4, E2-S6.

**Вне объёма (жёстко):** realtime WebSocket и тикеты, `src/protocol/`, редактор/WebView, совместное редактирование, outbox, `sync/push`/`sync/pull`, change feed, создание/удаление/восстановление заметок, checklist, расписание и occurrence, shared workspace и приглашения, поиск, вложения, push, TanStack Query (AD-51), Sentry, E2EE, таблица `yjs_updates`.

### NonFunctional Requirements

NFR1 — **Gates:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` (без аргумента падает — TTY), `npx vitest run`, `npm run ci` — 0 в каждой стори.
NFR2 — **Boundaries:** `heroui-native` только в `shared/ui`; hex только в токенах; `StyleSheet.create` только в `shared/ui`; `pages`/`widgets` не импортируют `shared/lib`; сеть только в `shared/api` и движках.
NFR3 — **No network in tests, no secrets:** транспорт инъектируется, `globalThis.fetch` в vitest падает; токены только в SecureStore, не в логах/URL/SQL; в отчётах нет паролей.
NFR4 — **Limits & budgets:** 2 (max 4) параллельных, ≤10 запросов/с, 12 MiB на сессию, ≤512 KiB на заметку, `contentBudgetBytes` 64 MiB (потолок без замера 128 MiB); значения — в `shared/config`.
NFR5 — **Offline list:** экран списка и его хуки без сети; в авиарежиме список и заголовки доступны, logout не происходит.
NFR6 — **Traceability:** одна стори — один коммит с id; отчёт по стори в её файле; числа — только в `measurements.md`.
NFR7 — **Build & release:** staging-конфиг build-time (AD-45); стори с нативным модулем (`expo-secure-store`) обязана пересобрать release x86_64, переустановить APK и проверить AC на эмуляторе.

### Additional Requirements

AR1 — Контракт как релиз (AD-15): типы только из `contracts/generated/openapi.d.ts` через `src/shared/api/contract.ts`; локальные надстройки — поверх `components['schemas'][…]`. → E2-S1.
AR2 — Одно хранилище, одна транзакция (AD-25): WAL, `withExclusiveTransaction`, миграции вперёд; v2 добавляет `yjs_snapshot`, `yjs_updates` не создаётся. → E2-S1.
AR3 — BLOB в драйвере: `SqlValue += Uint8Array`; биндинг/чтение в `expoDriver` и `nodeDriver`; `state` не кодируется в base64 (AD-55 считает `length(state)`). → E2-S1.
AR4 — Сессия переживает офлайн (AD-36/AD-37): четыре состояния, `DEGRADED` без выгрузки, `REJECTED` read-only, `LOGGED_OUT` только явно, `epoch` на каждой операции. → E2-S2.
AR5 — Три владельца состояния (AD-41) и FSD (AD-50): проекция — SQLite через `entities/*`, контент — `Y.Doc`, UI — React-состояние; движки в `shared/lib`; пустых срезов нет. → E2-S2, E2-S3, E2-S4, E2-S7.
AR6 — Заголовок — производная с одним писателем (AD-26): пишет только контентный слой, отдельной транзакцией после дебаунса 300 мс; upsert проекции `title` не трогает. → E2-S3, E2-S4.
AR7 — Bootstrap-контент по HTTP (AD-54): единственный транспорт prefetch; ETag `ncb1` в `yjs_snapshot.etag`; `304` без тела и без применения; окно видимых + 1–2 экрана, отмена, пауза в background. → E2-S4, E2-S5.
AR8 — Бюджет и вытеснение (AD-55): 64 MiB, учёт `length(state)` в той же транзакции, LRU по `last_used_at`, защищённые строки, вытеснение всего контента заметки, проекция и `title` остаются, нет кандидатов → prefetch стоп. → E2-S6.
AR9 — Нет клиентского кэша HTTP (AD-51): онлайн-чтения материализуются в SQLite, второй кэш не вводится. → E2-S1, E2-S3, E2-S5.
AR10 — HeroUI за `shared/ui`, токены (AD-52/AD-53): экран входа и список — только обёртки; новые состояния (баннер `DEGRADED`, пометка «контент не загружен») на семантических токенах. → E2-S2, E2-S7.
AR11 — Observability без секретов (AD-39): тела и токены не логируются; допустимы `traceId`, коды, ID, счётчики prefetch; единственный инструмент на устройстве — debug-only `/dev-content`. → E2-S1, E2-S5, E2-S6.
AR12 — Conformance (AD-44): в CI исполняются `refresh`, `yjsSchema`, `noteContentBootstrap`; YAML-парсера в стеке нет — нужные секции транскрибируются в TS, тест построчно сверяет транскрипцию с пиновым `contracts/fixtures.yaml` и пересчитывает ETag-векторы независимо. → E2-S1, E2-S4.
AR13 — Staging как проверяемая среда: `apiOrigin` staging; аккаунт и 20–25 заметок засеяны backend-скриптом; ручные проверки — `System.Net.Http.HttpClient` с `TryAddWithoutValidation` (не `curl.exe`: теряет кавычки и даёт ложный `200` вместо `304`). → E2-S2, E2-S4, E2-S7, E2-S8.

### UX Design Requirements

UX-контракта в репозитории нет; ниже — инварианты из PRD §7 и AD-47/AD-52/AD-53, не являющиеся UX-спецификацией.

UX-DR1 — Экран входа: email/пароль, вход и регистрация, loading, типизированные ошибки (`401`, `409`, `422`, сеть), пароль скрыт. → E2-S2.
UX-DR2 — Строка списка: заголовок, детерминированный плейсхолдер, отдельная пометка «контент не загружен» (отличимая от «ещё не скачано»); пустая строка вместо заголовка невозможна. → E2-S7.
UX-DR3 — Состояния сессии видны: `DEGRADED` — баннер без ухода на вход; `REJECTED` — вход, а не пустой список с ошибкой. → E2-S2, E2-S7.

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 (R1) | 2.2, 2.8 | register/login/refresh/logout/me, SecureStore, single-flight, `epoch`, четыре состояния, явный logout с wipe |
| FR2 (R2) | 2.3, 2.7 | ровно один `PERSONAL`/`READY` workspace, его `id` — источник списка |
| FR5 (R5) | 2.4, 2.5, 2.7 | bootstrap-GET, применение полного `update`, `title` из `Y.Text` с дебаунсом, плейсхолдер и пометка |
| FR8 (R8) | 2.2, 2.3, 2.7, 2.8 | `DEGRADED` вместо logout, чтение из SQLite, авиарежим, отсутствие сети на экране |
| FR14 (R14) | 2.1, 2.8 | пин 1.1.0, сгенерированные типы, типизированный `Problem`, `Unsupported` |
| FR9 (R9) | 2.4, 2.6 | проверка generation/schema до применения, защита контента от вытеснения при незавершённых состояниях |

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка | Файл стори |
| --- | --- | --- | --- | --- | --- | --- |
| E2-S1 | Фундамент | Контракт 1.1.0, конфиг лимитов, типизированный `shared/api`, миграция v2 `yjs_snapshot`, BLOB, тест-инфраструктура без сети | — | AD-15, AD-25, AD-38, AD-45, AD-50, AD-51, AD-54, AD-55 | `vitest`, `npm run ci`, grep «типы только из `shared/api/contract.ts`» | [E2-S1](../../implementation-artifacts/epic-2/stories/E2-S1-foundation-contract-config-api-client.md) |
| E2-S2 | Сессия и вход | Четыре состояния, SecureStore 58.0.2, single-flight refresh с `requestId`, `epoch`, экран входа и gate; пересборка release x86_64 | S1 | AD-12, AD-13, AD-36, AD-37, AD-38, AD-39, AD-41, AD-45, AD-50, AD-52, AD-53 | `vitest` (state machine, трассы `refresh`), staging-probe, `adb` | [E2-S2](../../implementation-artifacts/epic-2/stories/E2-S2-session-sign-in-and-gate.md) |
| E2-S3 | Workspace и проекция | Резолв `PERSONAL`, постраничная выгрузка заметок, `upsertMany` с сохранением `title`, удаление `DEFAULT_WORKSPACE_ID` | S2 | AD-24, AD-25, AD-26, AD-38, AD-41, AD-46, AD-50, AD-51 | `vitest` (резолв, пагинация, upsert), устройство | [E2-S3](../../implementation-artifacts/epic-2/stories/E2-S3-workspace-and-notes-projection.md) |
| E2-S4 | Контент и заголовок | Канонический base64 на фикстурах, `Y.Doc`, ETag/304, generation/schema guard, `title` 300 мс | S1, S3 | AD-3, AD-4, AD-26, AD-27, AD-35, AD-38, AD-43, AD-47, AD-54 | `vitest` (codec, apply, дебаунс, snapshot), staging-probe 304 | [E2-S4](../../implementation-artifacts/epic-2/stories/E2-S4-content-bootstrap-and-title.md) |
| E2-S5 | Prefetch окном | Видимые + 2 экрана, 2 (max 4) параллельных, ≤10/с, 12 MiB, ≤512 KiB, отмена, пауза по `AppState`, замеры | S4 | AD-23, AD-24, AD-41, AD-47, AD-50, AD-54 | `vitest` (лимиты, 304, отмена), `measurements.md` S2.5 | [E2-S5](../../implementation-artifacts/epic-2/stories/E2-S5-prefetch-window.md) |
| E2-S6 | Бюджет и вытеснение | 64 MiB, учёт байт, LRU, защищённые строки, «кандидатов нет → prefetch стоп», замеры | S4, S5 | AD-25, AD-26, AD-35, AD-50, AD-55 | `vitest` на синтетике 1000 заметок, `measurements.md` S2.6 | [E2-S6](../../implementation-artifacts/epic-2/stories/E2-S6-content-budget-and-eviction.md) |
| E2-S7 | Экран списка | Реальная проекция, заголовки по мере prefetch, пометка «контент не загружен», состояния, sign-out, офлайн | S3, S5, S6 | AD-24, AD-26, AD-41, AD-47, AD-50, AD-51, AD-52, AD-53, AD-54, AD-55 | `vitest` + release x86_64 + `adb`-сценарии + скриншоты | [E2-S7](../../implementation-artifacts/epic-2/stories/E2-S7-notes-list-ui-and-offline-states.md) |
| E2-S8 | Приёмка эпика | Сквозные сценарии staging/эмулятор, матрица ошибок и сессии, границы, сводные числа, финальный отчёт | S1–S7 | AD-15, AD-24, AD-36, AD-37, AD-38, AD-44, AD-45, AD-54, AD-55 | все гейты + staging + `epic-2-final-report.md` | [E2-S8](../../implementation-artifacts/epic-2/stories/E2-S8-epic-acceptance.md) |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

Пользователь без сети видит список из 1000 заметок из SQLite; каркас, токены, HeroUI за `shared/ui`, миграции, репозиторий и гейты готовы к следующему эпику. Стори 1.1–1.6 в `done`, закрыт до `7a3a7ba`. В этом проходе не пересматривается.

### Epic 2: Authorized content bootstrap (этот проход)

Пользователь входит на staging, получает личный workspace, видит реальные заметки и их заголовки, скачанные по AD-54, читает список и заголовки офлайн после первого заполнения; объём контента на устройстве ограничен бюджетом и вытеснением по AD-55.
**FRs covered:** FR1, FR2, FR5, FR8, FR14, FR9 (частично). **NFRs:** NFR1–NFR7. **UX-DR:** UX-DR1–UX-DR3. **Стори:** 8 (2.1–2.8).

### Epics 3+ — не нарезаются в этом проходе

Только границы, чтобы требования не выглядели забытыми:

- **Realtime и совместное редактирование (R7, остаток R9):** `src/protocol/`, тикеты, WebSocket, `yjs_updates`, компакция по durable state vector (AD-33/AD-34), Q-4.
- **Редактор (R5 в полном объёме):** WebView-зеркало ProseMirror, схема на границе (AD-43), лимит документа 512 KiB.
- **Outbox и sync (R8 в полном объёме, R9):** `sync/push`/`sync/pull`, change feed, конфликты metadata (AD-29/AD-30/AD-31), курсор и `authorization_generation`.
- **Удаление и корзина (R13):** tombstone/restore/purge, retention (AD-46).
- **Checklist, расписание, occurrence (R6, R10–R12):** AD-49, AD-40.
- **Shared workspace и приглашения (R3, R4):** AD-48.
- **Вложения (R15), push, поиск, E2EE** — отложенные границы родительского spine.

## Epic 2: инварианты и порядок

**Epic goal.** Довести клиент от «офлайн-список из синтетического сида» до «настоящее приложение на staging»: вход и личный workspace, реальные заметки, заголовки из скачанного Yjs-контента, офлайн-чтение и управляемый объём контента — на закреплённом контракте 1.1.0 и без единой строки realtime.

**Что эпик доказывает и что нет.** Доказывает: контракт исполняется в коде (типы, `Problem`, retry, ETag/304), сессия переживает офлайн и не разлогинивает, проекция сходится с сервером постранично, заголовок выводится из Yjs единственным писателем, prefetch укладывается в лимиты, бюджет вытесняет контент, не теряя данные, список читается без сети. Не доказывает: совместное редактирование, сходимость CRDT-апдейтов, конфликты metadata, создание/удаление заметок.

### Инварианты эпика (действуют на все стори)

1. **Контракт неприкосновенен:** `contracts/generated/openapi.d.ts` не редактируется, типы импортируются через `src/shared/api/contract.ts`; пин проверяет `contractPin.test.ts`.
2. **Сеть — только в движках:** `fetch` живёт в `src/shared/api`; инициируют `shared/lib/session`, `shared/lib/content` и слой обновления проекции; `pages`/`widgets` не импортируют `shared/lib` (Steiger `local/pages-no-shared-lib`); экран списка без сети.
3. **Тесты без сети и без рендера:** `FakeTransport`, падающий `globalThis.fetch` в setup, чистые ядра вместо рендера (в стеке нет `react-test-renderer`/`@testing-library/react-native`).
4. **Токены только в SecureStore:** единственный модуль с `expo-secure-store` — `shared/lib/session/vault/secureStoreVault.ts`.
5. **`title` пишет только контентный слой** (AD-26): `UPDATE notes SET title` — только в `shared/lib/content/**`.
6. **`yjs_updates` не создаётся** до realtime-эпика; `yjs_snapshot` — единственная таблица контента, колонки по AD-55.
7. **Лимиты — в конфиге:** 64 MiB, 12 MiB, 512 KiB, 2/4, 10/с, 300 мс — `src/shared/config/*`.
8. **Staging проверяется вручную:** `vitest` без сети; staging — `HttpClient` и release-сборка на эмуляторе; destructive-пробы refresh (replay с другим `requestId`) — только на одноразовом аккаунте, созданном тут же, никогда на приёмочном.
9. **Одна стори — один коммит** с id (`feat(E2-S<n>): …`); дерево чистое; числа — только в `measurements.md`.
10. **Объём не расширяется:** находка, требующая realtime/sync/outbox/редактора, — открытый вопрос, а не реализация.

### Порядок реализации и зависимости

```text
E2-S1 (фундамент: контракт + конфиг + shared/api + миграция v2 + BLOB + тест-инфраструктура)
  └── E2-S2 (сессия + вход + gate; пересборка release x86_64)
        └── E2-S3 (workspace + проекция + upsert + удаление DEFAULT_WORKSPACE_ID)
              └── E2-S4 (контент: codec, Y.Doc, ETag/304, title 300 мс)
                    ├── E2-S5 (prefetch окном + лимиты + отмена/пауза)
                    │     └── E2-S6 (бюджет и вытеснение AD-55)
                    └── E2-S7 (экран списка: пометка, состояния, sign-out, офлайн)
                          └── E2-S8 (приёмка эпика)
```

Обоснование порядка: (а) сессия нужна любому сетевому вызову — без `Authorization: Bearer` не существует ни `GET /workspaces`, ни `GET /notes/{id}/content`; (б) вытеснение без prefetch нечего проверять, а prefetch без бюджета нарушает AD-54/Q-3, поэтому 2.5 → 2.6, и только после них экран получает осмысленную пометку «контент не загружен». Обратных зависимостей нет: каждая стори опирается только на предыдущие.

## Риски

1. **E2-S2 — самая крупная стори** (движок сессии + SecureStore + вход + gate + пересборка). Если не влезает в одну сессию сборщика — резать по границе «движок и тесты» / «UI и устройство», не смешивая с E2-S3.
2. **Нет change feed и tombstone** → удалённая на сервере заметка остаётся локально; поведение зафиксировано тестом (2.3, AC8), удаление придёт с `sync/pull`.
3. **Нет `NetInfo`** (нет в закреплённом стеке) → офлайн распознаётся по отказу запроса; пауза prefetch — по `AppState`.
4. **`crypto.getRandomValues` в Hermes** может отсутствовать, а полифил `react-native-get-random-values` запрещён → ULID на своём генераторе с fallback: уникальность и монотонность гарантированы, криптостойкость — нет (приемлемо для `requestId`, защита от replay на сервере).
5. **`yjs_updates` не создаётся** → защита `acked = 0`/`quarantined = 1` реализуется условным запросом (no-op до realtime-эпика), карантин generation/schema живёт как состояние контента, а не строка таблицы.
6. **Steiger `fsd/insignificant-slice`** может пометить `entities/session`, `entities/workspace`, `features/auth`; исключение — точечно на срез с обоснованием (как `entities/note` в Epic 1), не на слой.
7. **Два «бюджета» легко спутать:** 12 MiB — сессия prefetch (AD-54), 64 MiB — устройство (AD-55); разные константы, разные модули, разные разделы отчёта.
8. **Транскрипция фикстур:** YAML-парсера нет, фикстуры переносятся в TS; защита — пиновый `contracts/fixtures.yaml` (sha256 `521dfc3d…`), построчная сверка нужных секций и независимый пересчёт ETag-векторов.
9. **Staging-лимиты:** per-user 30 burst / 10 rps на контент; prefetch обязан укладываться, иначе `429`.
10. **Node 22 в среде против Node 24 в spine** — отклонение Epic 1 сохраняется; гейты на 22 зелёные.
11. **`curl.exe` и `If-None-Match`:** в этой среде кавычки теряются, сервер отвечает `200` — проверки `304` только `HttpClient`.
12. **Пересборка release обязательна** после `expo-secure-store`: без неё AC на устройстве невыполним.

## Приложение A. Стек и пины, используемые эпиком

| Что | Версия | Откуда |
| --- | --- | --- |
| Expo SDK / `expo` | 58.0.23 | `package.json` Epic 1 |
| React Native / React | 0.88.1 / 19.3.1 | там же |
| Expo Router | 58.0.30 | там же |
| `expo-sqlite` | 58.0.15 | там же |
| `expo-secure-store` | **58.0.2** (E2-S2) | spine, Stack |
| `yjs` | **13.6.33** (E2-S4) | spine, `sync-core.json` |
| `lib0` | **0.2.120** (E2-S4, оракул каноничности base64) | spine, `sync-core.json` |
| TypeScript / oxlint / steiger / vitest | 7.0.2 / 1.93.0 / 0.10.0 / 5.1.0 | `package.json` Epic 1 |
| Контракт | 1.1.0 (`getNoteContent`, ETag `ncb1`) | `contracts/releases/1.1.0`, пин `8659389` |
| Фикстуры | `contracts/fixtures.yaml`, sha256 `521dfc3d116940edec5d9823f833039f2e4f20b35f22000ec959cdfb1ca3ff0a` | пиновый артефакт клиента |
| Staging | `https://notespaces-backend-staging.afanasienka.workers.dev/v1` | `shared/config/env.ts` |

Других зависимостей эпик не добавляет: ни axios, ни TanStack Query, ни ULID-пакетов, ни `react-native-get-random-values`, ни YAML-парсера, ни тест-рендерера.

## Приложение B. Открытые вопросы и границы (не решаются в эпике)

1. **Q-4 (владелец пакета `protocol`)** — realtime-эпик; `src/protocol/` в Epic 2 не создаётся.
2. **Удалённые на сервере строки** остаются в проекции до change feed/`sync/pull` (риск 2).
3. **Бюджет 64 MiB — стартовая оценка** (AD-55, Q-3): выставляется по реальному распределению размеров после первых недель; это настройка конфига.
4. **Криптостойкость ULID** без `crypto.getRandomValues` (риск 4) — при требовании криптостойких ID нужно отдельное решение о зависимостях.
5. **`userId` в локальных строках** (AD-37) не вводится: скоуп задаёт `workspace_id` личного workspace, смена пользователя и явный logout делают полный wipe. Мультипользовательский режим без wipe потребует колонки и миграции.
6. **Таймзона даты в строке списка** (AD-40) остаётся устройственной; пересматривается с расписаниями.
7. **`app/providers` как маршрут Expo Router** (открытый вопрос Epic 1) не менялся.

## Приложение C. Проверка на staging: инструменты и ограничения

- **HTTP-пробы — только `System.Net.Http.HttpClient`** с `TryAddWithoutValidation` для `Authorization` и `If-None-Match`. `curl.exe` в этой среде теряет кавычки в `If-None-Match`: сервер игнорирует валидатор, отвечает `200`, и напрашивается ложный вывод «304 не работает».
- **`GET /v1/me` без токена** отвечает `401` + `application/problem+json` (проверено 2026-11-11) — staging живой.
- **Destructive-пробы refresh запрещены на приёмочном аккаунте.** Повтор `POST /auth/refresh` с другим `requestId` (или вне 30-секундного окна) отзывает всё семейство токенов (`409`), после чего аккаунт непригоден для приёмки. Такая проба выполняется только на одноразовом аккаунте, созданном непосредственно перед ней, и её результат фиксируется как «семейство отозвано».
- **Креды и токены** — только в `.env.local` и SecureStore; в отчётах и в этом документе допускается только email.
- **Устройство:** release-сборка x86_64 (`.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64`), `adb install -r`, `am force-stop`/`am start -W`; скриншоты — `cmd /c "adb exec-out screencap -p > …"` (PowerShell портит PNG).

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждое требование PRD покрыто хотя бы одной стори | Да: FR1 (2.2, 2.8), FR2 (2.3, 2.7), FR5 (2.4, 2.5, 2.7), FR8 (2.2, 2.3, 2.7, 2.8), FR14 (2.1, 2.8), FR9 (2.4, 2.6) |
| Нет forward-зависимостей внутри эпика | Да: S1 → S2 → S3 → S4 → {S5 → S6, S7} → S8 |
| Таблицы создаются там, где нужны | Да: `yjs_snapshot` — в S1 (нужна S4 и S6); `yjs_updates` не создаётся |
| Каждая стори проверяема отдельно | Да: свои AC, команды, тесты; UI и приёмка дополнительно требуют staging + release x86_64 + `adb` |
| Замеры — часть стори | Да: prefetch (S5), бюджет/вытеснение (S6), 304 (S4, S8), офлайн и холодный старт (S7, S8) |
| Объём не шире PRD | Да: ни realtime, ни outbox, ни sync, ни редактора, ни удаления, ни checklist, ни расписания; grep-AC в S8 |
| Пустых срезов нет | Да: `entities/session` (S2), `entities/workspace` (S3), `features/auth` (S2) — все с публичным API и потребителем |
| Гейты и границы | Да: NFR1/NFR2 закреплены в S1 и повторяются в каждой стори; итоговый grep — в S8 |
| Полные тексты стори не дублируются здесь | Да: AC, файлы, проверка и «вне объёма» — в файлах стори (колонка «Файл стори») |
