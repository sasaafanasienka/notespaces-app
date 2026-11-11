---
type: prd
status: final
title: "NoteSpaces Mobile — Epic 2: Authorized content bootstrap (derived)"
project: notespaces-app
epic: 2
created: "2026-11-11"
derived: true
derivedFrom: "_bmad-output/initiative-notespaces/initiative-notespaces.md (notespaces-backend)"
baseline: "7a3a7ba"
---

# Epic 2 — Authorized content bootstrap

> **PRODUCTION NOTE — производный артефакт.**
> Это не исходный PRD продукта. Epic 1 закрыл walking skeleton (офлайн-список из SQLite).
> Epic 2 добавляет первый настоящий онлайн-вертикальный срез: вход, личный workspace, реальные
> заметки с сервера и bootstrap контента по AD-54/55. Источник требований — инициатива
> `notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md`,
> архитектура — `ARCHITECTURE-SPINE.md` (AD-24…AD-55). При расхождении побеждает spine.

## 1. Product

NoteSpaces — offline-first заметки с личными и общими workspace. Epic 1 дал локальную проекцию,
список 1000 заметок, токены и HeroUI. Epic 2 делает приложение **настоящим**: пользователь
входит на staging, получает свой личный workspace, видит реальные заметки и их заголовки,
скачанные через `GET /notes/{id}/content`, и может читать список офлайн после первого успешного
заполнения.

**Почему именно этот срез.** AD-54 (HTTP bootstrap, prefetch окном) и AD-55 (бюджет/вытеснение)
не имеют смысла без авторизации и реального списка. Realtime-редактор (R7) — следующий эпик:
он требует `protocol/`, тикетов и WebSocket, а этот эпик сознательно заканчивается на чтении.

## 2. Requirements (subset инициативы)

- **R1 — Password authentication.** Регистрация и вход по email/паролю на staging; access token
  15 минут, ротируемый refresh token; single-flight refresh; logout только явный.
- **R2 — Personal workspace.** После входа клиент находит ровно один `PERSONAL` workspace и
  использует его для списка. Личный workspace нельзя удалить/передать/расшарить — это инвариант
  сервера, клиент его не нарушает.
- **R5 — Text notes (read path).** Заголовок — `Y.Text` внутри Yjs; клиент получает контент по
  bootstrap-GET и выводит `title` из документа. Редактор и создание контента не входят.
- **R8 — Offline notes (read path).** После первого заполнения список и заголовки читаются из
  SQLite без сети. Локальные мутации, outbox и sync-движок не входят.
- **R14 — Contract.** Клиент пинит контракт 1.1.0 и использует сгенерированные типы, а не
  переписанные руками.
- **R9 (частично) — Content convergence substrate.** Применение полного Yjs-снапшота и проверка
  generation/schema; совместное редактирование и компакция tail — следующий эпик.

## 3. Scope

1. **Контракт и API-клиент.**
   - `contracts/generated/openapi.d.ts` из backend-репозитория, версия контракта 1.1.0.
   - `shared/api`: `fetch`-клиент, типизированные `Problem`-ошибки, retry GET по сети/429/503,
     `Authorization: Bearer`, `Idempotency-Key` там, где он нужен (в этом эпике — только
     регистрация/login без мутаций заметок).
   - Build-time `apiOrigin` для staging; никакого рантайм-переключателя среды (AD-45).
2. **Сессия (AD-36/AD-37).**
   - `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `GET /me`.
   - `expo-secure-store` 58.0.2: access/refresh только там; в логи/URL/аналитику не попадают.
   - Состояния `AUTHENTICATED`, `DEGRADED`, `REJECTED`, `LOGGED_OUT`; `DEGRADED` разрешает
     локальное чтение/запись, но не выгрузку; `REJECTED` — read-only; `LOGGED_OUT` — только
     явное действие и полный wipe.
   - Single-flight refresh, `epoch` сессии, ответы старого epoch отбрасываются.
   - Экран входа: email/пароль, регистрация и вход, ошибки, loading.
3. **Workspace и проекция заметок.**
   - `GET /workspaces` → ровно один `PERSONAL` `READY`; его id — источник для списка.
   - `GET /workspaces/{id}/notes` постранично (cursor/limit), upsert в `notes`; `raw_json`
     сохраняет неизвестные поля; `lifecycle = READY` для обычного списка.
   - `count` и keyset-пагинация Epic 1 остаются; `DEFAULT_WORKSPACE_ID = 'seed-workspace-a'`
     удаляется, workspace приходит из сессии.
   - Полное обновление проекции при входе/foreground; change feed и outbox не входят.
4. **Контент и заголовок (AD-26, AD-54).**
   - `shared/lib/content`: нативный `Y.Doc`, применение полного `update` (base64 → Yjs),
     проверка `noteGeneration` и `schemaVersion`; несовпадение — карантин/read-only (AD-35/43).
   - `GET /notes/{id}/content` с `If-None-Match`; `304` — без тела и без применения; `200` —
     полный state update. `title` пересчитывается из `doc.getText('title')` с дебаунсом 300 мс и
     пишется только контентным слоем.
   - Хранилище: миграция v2 `yjs_snapshot(note_id, generation, state, applied_seq, etag,
     last_used_at)`, PK `(note_id, generation)`. `yjs_updates` не нужен до realtime-эпика.
   - Base64 — свой канонический кодек без новых зависимостей; тесты на фикстурах контракта.
5. **Prefetch окном (AD-54).**
   - Видимые строки + 1–2 экрана вперёд; окно сдвигается при скролле; отмена при уходе с экрана,
     пауза в background.
   - 2 параллельных запроса по умолчанию (максимум 4), ≤10/с; 12 MiB на сессию; ≤512 KiB на
     заметку; ETag-кэш; повторно скачанное не тянется.
6. **Бюджет и вытеснение (AD-55).**
   - `contentBudgetBytes` 64 MiB стартово (конфиг, не хардкод); учёт `length(state)`.
   - LRU по `last_used_at`, сначала не использовавшиеся ≥ 7 дней; защищены `acked = 0`,
     `quarantined = 1`, outbox, курсор, сессии, открытая заметка и видимое окно.
   - Вытесняется весь контент заметки; проекция и `title` остаются. Если кандидатов нет —
     prefetch останавливается, бюджет может быть превышен, данные не теряются.
7. **UI.**
   - Session gate: без сессии — экран входа; с сессией — список.
   - Список читает только SQLite; заголовок или детерминированный плейсхолдер, тип, дата
     (Epic 1). Состояния loading/empty/error; ошибка авторизации ведёт на вход, а не в пустой
     список. Sign-out в списке.
   - Явная пометка «контент не загружен» для заметки после вытеснения/без контента; открытие
     заметки не входит, редактор — следующий эпик.
8. **Тесты и приёмка.**
   - Contract/mapping, session state machine и refresh, миграции v2, upsert проекции,
     Yjs-apply/заголовок, prefetch (ETag/304, лимиты), eviction (границы, защищённые строки).
   - CI без сети: фейковый HTTP-сервер/инъекция транспорта. Staging — только ручная/E2E
     проверка, не в `vitest` по умолчанию.

## 4. Non-goals (жёстко)

Realtime WebSocket, тикеты, `protocol/`, редактор/WebView, совместное редактирование, outbox,
`sync/push`/`sync/pull`, change feed, создание/удаление/восстановление заметок, checklist,
расписание и occurrence, shared workspace и приглашения, поиск, вложения, push, TanStack Query
(AD-51), Sentry, E2EE. Никаких пустых `widgets`/`features`/`entities` «на будущее».

## 5. Constraints

- Backend: **staging** `https://notespaces-backend-staging.afanasienka.workers.dev/v1`
  (`contracts/environments.yaml`, status ACTIVE). Тестовый аккаунт создаётся через
  `POST /v1/auth/register`, пароль — простой алфавитно-цифровой для ввода через `adb`.
- Секреты и пароли не коммитятся и не логируются; `.env.local` в `.gitignore`; токены — только
  SecureStore. В отчёте можно указать email, но не пароль.
- Контракт 1.1.0; `/notes/{id}/content` уже реализован на backend (ETag `ncb1`, 304,
  лимит 512 KiB, per-user 30 burst / 10 rps).
- Стек: Expo 58.0.23, RN 0.88.1, React 19.3.1, TS 7.0.2, Expo Router 58.0.30, expo-sqlite
  58.0.15, expo-secure-store 58.0.2, Yjs 13.6.33, lib0 0.2.120, FlashList 2.3.3, остальное — как
  в `ARCHITECTURE-SPINE.md`. Новых библиотек сверх стека не вводить.
- Менеджер пакетов — npm (один lockfile).
- Гейты: `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`.
  `npx steiger` без аргумента падает — гейт `steiger ./src`.
- Границы: `heroui-native` только в `shared/ui`; hex только в токенах; `StyleSheet.create` только
  в `shared/ui`; `pages` не импортируют `shared/lib`; список не делает сетевых вызовов.

## 6. Staging seed (операционная необходимость)

Чтобы проверить заголовки, нужны заметки с контентом. В backend-репозитории есть
`scripts/staging-hitl-smoke.mjs`: он логинится, создаёт TEXT-заметку, получает realtime-тикет и
пишет `title` через Yjs. Запуск с `STAGING_EMAIL`/`STAGING_PASSWORD` создаёт по одной заметке за
раз; для 20–30 заметок запустить 20–30 раз. Это единственный допустимый способ seeding’а в этом
эпике: клиент ещё не умеет писать контент. Backend-скрипт и его репозиторий не изменять.

## 7. Acceptance criteria эпика

1. **Вход.** На чистой установке регистрация нового staging-аккаунта и повторный вход работают;
   access/refresh лежат в SecureStore; после перезапуска приложения сессия восстанавливается
   (refresh single-flight). Явный logout чистит данные; сетевой отказ refresh переводит в
   `DEGRADED`, а не в logout.
2. **Реальный список.** После входа загружается ровно один PERSONAL workspace и все страницы
   `GET /workspaces/{id}/notes`; в списке — реальные заметки, `count` совпадает, дублей нет.
3. **Заголовки.** Для видимого окна контент скачивается через `GET /notes/{id}/content`,
   применяется к Y.Doc, `title` появляется в строке; до этого — плейсхолдер. Повторный prefetch
   неизменённой заметки даёт `304` и не применяет контент.
4. **Офлайн.** После первого заполнения авиарежим: список и уже скачанные заголовки читаются из
   SQLite, ни одного сетевого вызова на экране списка; приложение не разлогинивается.
5. **Prefetch и бюджет.** Окно не тянет весь workspace; 2 параллельных запроса и ≤10/с;
   сессия ≤12 MiB; при синтетическом превышении 64 MiB LRU вытесняет контент, но не трогает
   `acked=0`/`quarantined=1`/outbox/курсор/сессии/открытую заметку; после вытеснения заголовок
   остаётся, открытие требует сети и это видно.
6. **Ошибки.** `404`/`409` типизированы и не ретраятся; `429`/`503` ретраятся с jitter;
   `401` — один refresh; неизвестный `problem.code` — `Unsupported`, не маппинг.
7. **Гейты и границы.** `npm run ci` — 0; grep-проверки (heroui, hex, StyleSheet, сеть в
   списке, `pages → shared/lib`) — 0 совпадений; дерево чистое, каждая стори закоммичена с id.
8. **Отчёт.** Список стори, замеры prefetch/304/бюджета, отклонения, открытые вопросы; staging
   email без пароля.

## 8. Definition of done

Пользователь на staging входит, видит свой личный workspace и реальные заметки с заголовками,
скачанными по AD-54; после отключения сети список и заголовки остаются доступными; бюджет
контента и вытеснение работают по AD-55; все гейты зелёные; отчёт и коммиты на месте.
