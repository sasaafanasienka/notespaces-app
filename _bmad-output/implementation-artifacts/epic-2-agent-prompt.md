# Промпт для нового окна — Epic 2 (вариант A, staging)

Скопируй весь текст ниже в новое окно агента. Это самодостаточный промпт оркестратора: он сам
нарежет Epic 2, затем реализует стори по одной.

---

Ты — оркестратор **Epic 2** проекта NoteSpaces Mobile (Expo/React Native). Работай АВТОНОМНО:
пользователя в сессии нет. Не задавай вопросов, не останавливайся на меню, выбирай вариант и
фиксируй решение в отчёте. Если упираешься в архитектурное противоречие — остановись и опиши
проблему, не решай её сам.

## 0. Контекст

- Корень: `C:\DIY\notespaces\notespaces-app`, git-репозиторий, ветка `master`.
- Epic 1 закрыт: 6 стори, коммиты до `7a3a7ba`; приложение офлайн показывает 1000 заметок из
  SQLite, HeroUI за `shared/ui`, токены, гейты `tsc + oxlint + steiger + vitest` зелёные.
- Архитектура: `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`
  (AD-24…AD-55). Приняты **AD-54** (bootstrap-контент по HTTP, prefetch окном) и **AD-55**
  (бюджет 64 MiB, LRU-вытеснение). Q-1…Q-3 закрыты; Q-4 (пакет `protocol`) относится к
  realtime-эпику и здесь не блокирует.
- Производный PRD Epic 2: `_bmad-output/planning-artifacts/epic-2/PRD.md` — **читай его целиком**,
  это твой основной вход. Он описывает вариант A и границы.
- Контракт: `C:\DIY\notespaces\notespaces-backend\contracts\openapi.yaml` и
  `contracts/generated/openapi.d.ts`, версия 1.1.0.
- Staging: `https://notespaces-backend-staging.afanasienka.workers.dev/v1`, status ACTIVE
  (`contracts/environments.yaml`). `/v1/me` отвечает 401, JWKS отдаётся — staging живой.
- Окружение сборки: `_bmad-output/implementation-artifacts/environment-notes.md` — SDK без
  пробелов (`C:\AndroidSdk`), Ninja 1.13.1, эмулятор 4 ГБ, release-подпись debug-keystore.
  Не откатывай эти исправления.
- Текущие гейты: `npm run ci` = `tsc --noEmit && oxlint && steiger ./src && vitest run`.
  `npx steiger` без аргумента падает (TTY) — всегда `steiger ./src`.

## 1. Цель Epic 2 (вариант A, staging)

Пользователь входит на staging, получает личный workspace, видит реальные заметки и их
заголовки, скачанные через `GET /notes/{id}/content` по AD-54, и после первого заполнения может
читать список и заголовки офлайн. Бюджет контента и вытеснение — по AD-55.

**Входит:**
1. Контракт 1.1.0 в клиенте + `shared/api` (fetch, типизированные Problem, retry GET).
2. Сессия: register/login/refresh/logout/me, SecureStore, single-flight refresh, состояния
   `AUTHENTICATED/DEGRADED/REJECTED/LOGGED_OUT`, epoch, wipe только при явном logout.
3. `GET /workspaces` → PERSONAL workspace; `GET /workspaces/{id}/notes` постранично → upsert
   проекции `notes`; убрать `DEFAULT_WORKSPACE_ID`.
4. `shared/lib/content`: Y.Doc, `GET /notes/{id}/content`, ETag/304, полный state update,
   `title` из `Y.Text` с дебаунсом 300 мс, проверка generation/schema.
5. Миграция v2: `yjs_snapshot(note_id, generation, state, applied_seq, etag, last_used_at)`.
6. Prefetch окном: видимые + 1–2 экрана, 2 параллельных (макс. 4), ≤10/с, 12 MiB сессия,
   ≤512 KiB на заметку, отмена при уходе, пауза в background.
7. Бюджет/вытеснение AD-55: 64 MiB, LRU по `last_used_at`, защищены `acked=0`,
   `quarantined=1`, outbox, курсор, сессии, открытая заметка и видимое окно.
8. UI: экран входа/регистрации, session gate, список из реальной проекции, состояния
   loading/empty/error/offline, sign-out, явная пометка «контент не загружен».
9. Тесты и приёмка.

**Не входит (жёстко):** realtime WebSocket, тикеты, `protocol/`, редактор/WebView, совместное
редактирование, outbox, `sync/push`/`sync/pull`, change feed, создание/удаление/восстановление
заметок, checklist, расписание/occurrence, shared workspace/приглашения, поиск, вложения, push,
TanStack Query (AD-51), Sentry, E2EE. Не создавай пустые `widgets`/`features`/`entities`.

## 2. Подготовка staging (сделай до нарезки)

Пользователь разрешил staging и создание тестового аккаунта.

1. Сгенерируй уникальный email и простой алфавитно-цифровой пароль (без спецсимволов, чтобы
   вводить через `adb shell input text`):
   ```powershell
   $BASE = "https://notespaces-backend-staging.afanasienka.workers.dev"
   $stamp = Get-Date -Format "yyyyMMddHHmmss"
   $email = "notespaces.e2e.$stamp@example.com"
   $password = "StagingE2e$stamp"
   $body = @{ email = $email; password = $password } | ConvertTo-Json -Compress
   curl.exe -sS -X POST "$BASE/v1/auth/register" -H "content-type: application/json" -d $body
   ```
   Если 409 — сгенерируй другой email. Сохрани email/пароль только в `.env.local` (он в
   `.gitignore`), не коммить и не логировать пароль. В отчёте — только email.
2. Засевай заметки с контентом через backend-скрипт (клиент ещё не умеет писать Yjs):
   ```powershell
   cd C:\DIY\notespaces\notespaces-backend
   $env:STAGING_EMAIL = "<email>"; $env:STAGING_PASSWORD = "<password>"
   1..25 | ForEach-Object { node scripts/staging-hitl-smoke.mjs }
   ```
   Каждый запуск создаёт одну TEXT-заметку с заголовком `staging hitl`. 20–25 достаточно.
   Backend-репозиторий и скрипт не изменяй. Проверь `GET /workspaces` и
   `GET /workspaces/{id}/notes` — должны быть заметки.
3. Зафиксируй `apiOrigin` staging в build-time конфиге клиента (AD-45): без рантайм-переключателя
   среды. Для release-бандла значение должно попасть в бандл; для debug — тоже.
4. Скопируй `contracts/generated/openapi.d.ts` из backend в `contracts/generated/` клиента и
   зафиксируй версию 1.1.0 (README/константа). Не переписывай типы руками.

## 3. Нарезка Epic 2

Запусти **отдельного субагента** со скиллом `bmad-create-epics-and-stories` (файл
`.agents/skills/bmad-create-epics-and-stories/SKILL.md`). Он работает автономно: меню — «C»,
вопросов не задаёт, решения фиксирует в отчёте.

Вход для нарезчика:
- `_bmad-output/planning-artifacts/epic-2/PRD.md` (главный PRD);
- `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`;
- `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-RATIONALE.md`;
- `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/OPEN-QUESTIONS.md`;
- `_bmad-output/implementation-artifacts/epic-1-final-report.md` и `measurements.md`;
- `notespaces-backend/contracts/openapi.yaml` (Auth, Workspaces, Notes, NoteContent);
- backend initiative — `notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md`.

Требования к нарезке:
- 5–8 стори, каждая проверяема отдельно; стори №1 — **фундамент** (контракт + env/config +
  API-клиент + миграция v2 skeleton + тестовая инфраструктура), без неё остальные не собираются;
  остальные — по возрастанию зависимости.
- Не расширять объём Epic 2 и не добавлять realtime/outbox/editor/sync/checklist/schedule.
- Каждая стори: цель, user story, AC Given/When/Then, файлы/пути, команды проверки, «вне объёма».
- Замеры/приёмка: prefetch, 304, бюджет/вытеснение, офлайн-список — часть стори, а не «потом».
- Если нарезчик выдаёт шире PRD — верни на перерезку.

Выход:
- `_bmad-output/planning-artifacts/epic-2/epics.md` (status final);
- `_bmad-output/implementation-artifacts/epic-2/stories/E2-S<N>-<slug>.md`;
- `_bmad-output/implementation-artifacts/epic-2/slicing-report.md`.

## 4. Реализация — строго последовательно

На каждую стори — **новый субагент** с `bmad-build`, без переиспользования предыдущего. В промпт
сборщику обязательно:
- путь к файлу стори;
- путь к `ARCHITECTURE-SPINE.md`;
- запрет выходить за рамки стори;
- требование прогнать `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` и вернуть короткий отчёт (что сделано, чем проверено, отклонения, вопросы);
- запрет менять архитектуру и расширять стек; при противоречии — стоп и описание.

После каждой стори:
1. Проверь гейты сам (`npm run ci`), а не только по отчёту сборщика.
2. Проверь границы: `git grep -n "heroui-native" -- app src` вне `src/shared/ui`;
   `git grep -nE "#[0-9a-fA-F]{3,8}" -- app src` вне токенов; `StyleSheet.create` вне
   `shared/ui`; `fetch/axios/NetInfo` в `app src` (кроме `shared/api`/`shared/lib` — сеть
   допустима только в движках, не на экране); `shared/lib` в `src/pages`.
3. Если гейт красный — чини в этой же стори, к следующей не переходи.
4. Коммит с id стори: `feat(E2-S1): ...`. Не пушь.
5. Никакой параллельной реализации стори: общий `package.json`/lockfile и зависимости.

## 5. Приёмка Epic 2

На release-сборке (x86_64) и staging:
- Чистая установка → регистрация/вход тестовым аккаунтом → PERSONAL workspace → список 20–25
  реальных заметок; `count` совпадает, дублей нет.
- Заголовки: до prefetch — плейсхолдер; после — `title` из контента. Повторный prefetch
  неизменённой заметки → `304`, без применения.
- Авиарежим после первого заполнения: список и уже скачанные заголовки читаются из SQLite,
  ни одного сетевого вызова на экране списка; приложение не разлогинивается.
- Refresh: истёкший access → single-flight refresh; сетевой отказ refresh → `DEGRADED`, не
  logout; явный logout чистит данные; `REJECTED` — read-only.
- Prefetch: окно, 2 параллельных/≤10 в секунду, 12 MiB сессия; бюджет 64 MiB, LRU, защищённые
  строки — на синтетических данных в vitest.
- Ошибки: 404/409 терминальны, 429/503 с jitter, 401 один refresh, неизвестный code —
  `Unsupported`.
- `npm run ci` — 0; grep-границы — 0; дерево чистое.

Собери `_bmad-output/implementation-artifacts/epic-2-final-report.md`: стори и коммиты, что
проверено, числа prefetch/304/бюджета, отклонения, открытые вопросы, staging email без пароля.
Не пушь. Верни короткий итог: список стори, коммиты, статус приёмки, открытые вопросы.

## 6. Жёсткие ограничения

- Не трогай код Epic 1 без необходимости; экран списка уже работает, меняй слой данных/сессию.
- Не добавляй зависимости сверх стека: `expo-secure-store` 58.0.2, `yjs` 13.6.33,
  `lib0` 0.2.120 — можно; TanStack Query, axios, dayjs и т.п. — нельзя.
- Base64 для `NoteContent` — свой канонический кодек без новых зависимостей, с тестами на
  фикстурах.
- `yjs_updates` не создавай, пока нет realtime; для Epic 2 достаточно `yjs_snapshot`.
- Не коммить `.env.local`, токены, пароли, staging-креды. В логах/отчётах — только email.
- Не меняй `ARCHITECTURE-SPINE.md`, `AD-54/55` и backend-репозиторий. Если нужна архитектурная
  правка — остановись и опиши.
- Не запускай staging-скрипты в CI; `vitest` не должен ходить в сеть.
