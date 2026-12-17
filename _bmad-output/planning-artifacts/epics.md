---
status: final
stepsCompleted: [1, 2, 3, 4]
inputDocuments:
  - "_bmad-output/planning-artifacts/PRD.md"                                   # ПРОИЗВОДНЫЙ (derived: true) — дистилляция R1–R15 из инициативы
  - "_bmad-output/planning-artifacts/Architecture.md"                          # ПРОИЗВОДНЫЙ (derived: true) — копия spine с баннером
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"   # источник истины
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-RATIONALE.md"
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/OPEN-QUESTIONS.md"
  - "../notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md"
  - "../notespaces-backend/contracts/openapi.yaml"                              # components.schemas.Note
note: >
  PRD.md и Architecture.md в этом репозитории — производные артефакты (в них стоит
  derived: true). PRD дистиллирует R1–R15, ограничения и объём первого эпика из
  родительской инициативы; при расхождении побеждает инициатива. Архитектура —
  точная копия ARCHITECTURE-SPINE.md; при расхождении побеждает spine.
  UX-контракта (DESIGN.md/EXPERIENCE.md) в репозитории нет — UX-DR выведены из AD-52
  и AD-53 и из объёма эпика, а не из UX-спецификации, и это указано в их описании.
---

# notespaces-app — Epic Breakdown

## Overview

Документ разбивает требования NoteSpaces Mobile (R1–R15 инициативы, производный PRD, архитектурные решения AD-1…AD-53) на эпики и стори. В этом проходе нарезан **только первый эпик** — walking skeleton мобильного клиента: от пустого репозитория до работающего офлайн-экрана со списком из 1000 заметок. Остальные эпики в этом проходе не нарезаются (вне задания) и обозначены границей в разделе «Epic List».

Источник истины по требованиям — `initiative-notespaces.md` (R1–R15); источник истины по архитектуре — `ARCHITECTURE-SPINE.md`. Производные `PRD.md` и `Architecture.md` использованы как рабочая дистилляция и перечислены в `inputDocuments` с пометкой «производный».

## Requirements Inventory

### Functional Requirements

FR1 (= R1) — Password authentication. Пользователь регистрируется и входит по email и паролю; backend выдаёт короткоживущий access token и ротируемый refresh token.
**Статус в Epic 1:** вне объёма (авторизация запрещена объёмом эпика).

FR2 (= R2) — Personal workspace. При регистрации создаётся ровно один личный workspace; удалить, передать или открыть его другим нельзя.
**Статус в Epic 1:** вне объёма; для UI — инвариант, который не реализуется (экранов workspace в эпике нет).

FR3 (= R3) — Shared workspaces. Неограниченное число общих workspace, приглашения на зарегистрированные и незарегистрированные email.
**Статус в Epic 1:** вне объёма.

FR4 (= R4) — Workspace authorization. Роли Owner и Member; Owner управляет workspace и участниками, обе роли создают и редактируют заметки.
**Статус в Epic 1:** вне объёма; роли не моделируются.

FR5 (= R5) — Text notes. Параграфы, H1, H2, bold, italic, underline, strike без произвольного HTML.
**Статус в Epic 1:** частично — список читает `type` и производный заголовок строки (Story 1.6). Редактор, форматирование и контент вне объёма.

FR6 (= R6) — Checklist notes. Упорядоченные элементы с текстом и состоянием checked/unchecked.
**Статус в Epic 1:** частично — тип `CHECKLIST` отображается в строке списка (Story 1.6). Поведение checklist вне объёма.

FR7 (= R7) — Exclusive note editing. Заметка открывается в режиме просмотра последней сохранённой версии. Сервер выдаёт одному участнику ограниченное по времени эксклюзивное право на всю заметку; остальные видят, что она редактируется, и не могут её менять или удалять. При гонке проигравший получает уведомление. Право освобождается завершением и таймаутом. Новая заметка открывается у создателя в редактировании и остаётся за ним до завершения.
**Статус в Epic 1:** вне объёма (эксклюзивное редактирование, серверное право и realtime запрещены объёмом эпика).

FR8 (= R8) — Offline notes. Клиент локально читает, создаёт, изменяет и удаляет заметки, checklist и schedule без сети и синхронизирует операции после reconnect.
**Статус в Epic 1:** частично — офлайн-чтение длинного списка из локальной SQLite-проекции (Stories 1.4, 1.5, 1.6). Создание/изменение/удаление и sync вне объёма.

FR9 (= R9) — Offline edits without silent merge. Независимые офлайн-изменения сохраняются локально и применяются при связи только без конфликта права или версии; при конфликте версии не смешиваются, оригинал остаётся за подтверждённым владельцем, локальная версия сохраняется отдельной копией, пользователь уведомлён.
**Статус в Epic 1:** вне объёма.

FR10 (= R10) — One-time schedule. Заметку можно назначить на all-day дату в IANA timezone.
**Статус в Epic 1:** частично — в строке списка показывается дата `updatedAt` (Story 1.6). Расписание и timezone вне объёма.

FR11 (= R11) — Recurring schedule. daily/weekly/monthly, interval, weekdays, завершение по дате или count, пропуск occurrence.
**Статус в Epic 1:** вне объёма.

FR12 (= R12) — Occurrence state. Собственное состояние выполнения каждого occurrence.
**Статус в Epic 1:** вне объёма.

FR13 (= R13) — Recoverable deletion. Tombstone + retention window; удаление восстановимо в течение серверного окна.
**Статус в Epic 1:** частично — колонка `lifecycle` в схеме проекции и фильтр обычного списка (Stories 1.4, 1.5). Корзина, восстановление и purge вне объёма.

FR14 (= R14) — Contract. OpenAPI 3.1 и AsyncAPI версионируются и пригодны для генерации клиентов.
**Статус в Epic 1:** частично — форма `components.schemas.Note` используется как источник полей проекции и их типов (Story 1.4). Генерация клиента, drift-проверка и AsyncAPI вне объёма.

FR15 (= R15) — Future media boundary. Архитектура допускает вложения; загрузка, обработка и UI не входят в первый этап.
**Статус в Epic 1:** вне объёма.

### NonFunctional Requirements

NFR1 — Cold start. Холодный старт с 1000 заметок открывает список; методика замера и числа — в `_bmad-output/implementation-artifacts/measurements.md`.
**Покрытие:** Story 1.6 (числа), методика — Story 1.3.

NFR2 — Scroll. Скролл 1000 строк без заметных пропусков кадров; методика и результат — в `measurements.md`.
**Покрытие:** Story 1.3 (методика), Story 1.6 (числа).

NFR3 — Gates. Одна команда гоняет `tsc --noEmit`, `oxlint`, `steiger`, `vitest`; все зелёные.
**Покрытие:** Story 1.1 (скрипт `ci` и все четыре гейта появляются здесь); каждая последующая стори обязана оставлять все четыре зелёными.

NFR4 — Boundary proof. `grep` подтверждает: ни одного импорта `heroui-native` вне `shared/ui` и ни одного hex вне токенов; вывод — в отчёте.
**Покрытие:** Story 1.3 (граница heroui-native), Story 1.2 (hex), Story 1.6 (повторная проверка на экране).

NFR5 — Offline. Экран списка читает только SQLite; сетевых вызовов на экране нет.
**Покрытие:** Story 1.6.

NFR6 — Traceability. Каждая стори коммитится отдельно с её id в сообщении; отчёт по стори — что сделано, что проверено, отклонения, вопросы.
**Покрытие:** процессное требование ко всем стори 1.1–1.6.

### Additional Requirements

AR1 — **Starter template.** Проект создаётся шаблоном Expo (SDK 58, `expo` 58.0.23) и не пересобирается вручную; менеджер пакетов — тот, который создаёт шаблон; второй менеджер и второй lockfile запрещены. → Story 1.1.

AR2 — **TypeScript strict, один компилятор.** `typescript` 7.0.2, `strict: true`. Q-2 (оставлять 7.0.2 или откатываться на 5.9.x) **не решается** внутри эпика: если гейт `tsc` не проходит на 7.0.2, стори эскалирует Q-2, а не меняет компилятор молча. → Story 1.1.

AR3 — **FSD: слои и направление импортов (AD-50).** `app` → `pages` → `widgets` → `features` → `entities` → `shared`; импорт только вниз; `processes` не используется; у среза есть публичный API (`index.ts`); кросс-импорты между срезами одного слоя запрещены; направление проверяет Steiger в CI, а не договорённость. → Stories 1.1, 1.6.

AR4 — **Пустых срезов не создаём (AD-50).** `widgets`, `features`, `entities` не появляются «на будущее». Первый непустой срез — `entities/note` в Story 1.6 (он нужен, потому что `pages` не имеет права импортировать `shared/lib`). → Stories 1.1 (не создавать), 1.6 (создать непустым).

AR5 — **Одно хранилище, одна транзакция (AD-25).** Один SQLite-файл в режиме WAL; все записи через один сериализованный писатель; транзакция записи — `withExclusiveTransactionAsync` (`withTransactionAsync` запрещён); ссылочная целостность — на репозиториях, а не на `PRAGMA foreign_keys`; миграции версионированы и только вперёд. → Story 1.4.

AR6 — **Схема проекции по контракту (AD-15, AD-38).** `notes` содержит поля `id`, `workspace_id`, `title`, `type`, `lifecycle`, `note_generation`, `version`, `raw_json`, `updated_at`; неизвестные поля ответа сохраняются в `raw_json` и не теряются. → Story 1.4.

AR7 — **`title` — производная с одним писателем (AD-26).** В production-пути колонку `title` пишет только контентный слой (вне эпика). В Epic 1 колонка существует, читается, и заполняется только dev-фикстурой (сид), что явно помечено как граница. → Stories 1.4, 1.5, 1.6.

AR8 — **Репозитории обеспечивают целостность.** Пагинация только keyset-курсором с устойчивым порядком; фильтр `lifecycle` по умолчанию `READY` (AD-46: `PURGING` не показывается в обычных списках). → Story 1.5.

AR9 — **Нет клиентского кэша HTTP (AD-51) и нет сети на экране (AD-24).** TanStack Query и любой кэш HTTP запрещены; всё, что имеет локальную проекцию, читается из SQLite. → Story 1.6.

AR10 — **HeroUI Native за `shared/ui` (AD-52).** `heroui-native` импортируется только внутри `src/shared/ui`; страницы и виджеты используют обёртки; провайдеры (`HeroUINativeProvider`, `GestureHandlerRootView`) — в `app/providers`; стилизация — классы Uniwind/Tailwind v4, произвольные значения и `StyleSheet` с сырыми числами запрещены вне `shared/ui` и токенов. Кит принят условно — спайк с замером холодного старта и скролла. → Stories 1.3, 1.6.

AR11 — **Токены: два уровня, один источник (AD-53).** Примитивы `--color-<hue>-<step>` (50–900) + альфа-суффикс; семантика `bg`, `surface`, `surface-raised`, `text`, `text-muted`, `border`, `accent`, `on-accent`, `danger`, `success` отдельно для light и dark; источник `tokens/tokens.json`; генератор выдаёт **обе** цели — `global.css` с `@theme` и TS-объекты; имена HeroUI (`--background`, `--foreground`, `--accent`, `--accent-foreground`) маппятся на нашу семантику; hex в компонентах не пишется. → Story 1.2.

AR12 — **Инструменты и Node.** `steiger` 0.10.0, `oxlint` 1.93.0, `vitest` 5.1.0; Node.js 24.x (минимум 24.3) для тестов. Новых зависимостей сверх закреплённого стека не вводить: если инструменту нужна зависимость, это эскалация, а не установка «по ходу». → Story 1.1 и все последующие.

AR13 — **Пины стека.** Версии фиксируются точно (`--save-exact`) по таблице «Стек» в приложении к этому документу. Стори устанавливают только то, что им нужно; `expo-secure-store` нужен только эпику авторизации и в Epic 1 не устанавливается. → все стори.

AR14 — **Только foreground, без фоновых задач.** Background fetch, push и любые фоновые процессы в эпике не появляются (spine, Deferred). → все стори.

AR15 — **Наблюдаемость, среды, секреты (AD-39, AD-45).** Sentry, `environments.yaml`, тикеты и токены в Epic 1 не появляются: сетевого слоя нет. → все стори.

### UX Design Requirements

> **Важно:** UX-контракта (`DESIGN.md` / `EXPERIENCE.md`) в репозитории нет — Figma-палитра и UX-спецификация на момент нарезки отсутствуют. UX-DR ниже выведены из архитектурных решений AD-52/AD-53 и из объёма эпика; они не являются UX-спецификацией и при появлении UX-контракта подлежат пересмотру.

UX-DR1 — **Временная палитра.** `tokens/tokens.json` содержит временную палитру (нейтраль 50–900 + акцент 50–900) с явным TODO: цвета Figma не получены; замена палитры не должна менять имена семантических токенов и код компонентов. → Story 1.2.

UX-DR2 — **Две темы.** Каждый семантический токен имеет значение отдельно для light и dark; компоненты не знают, какая тема активна, и не содержат условных цветов. → Story 1.2.

UX-DR3 — **Кит наследует палитру.** Имена переменных HeroUI маппятся на семантические токены, поэтому компоненты кита выглядят в нашей палитре и в обеих темах; маппинг живёт в `global.css`, а не в компонентах. → Story 1.2, проверка наследования — Story 1.3.

UX-DR4 — **Строка списка.** Строка показывает заголовок, если он есть в проекции, иначе детерминированный плейсхолдер; тип (`TEXT`/`CHECKLIST`) и дату. Пустая строка вместо заголовка запрещена (AD-47). → Story 1.6.

UX-DR5 — **Скелетоны вместо пустоты.** Пока первая страница не прочитана, список показывает скелетоны строк, а не пустой экран и не мигание «нет заметок». → Story 1.6.

UX-DR6 — **Ноль сырых цветов.** Ни один компонент, страница или виджет не содержит hex/`rgb()`; цвет приходит только из семантических токенов. Проверяется grep'ом, а не ревью. → Stories 1.2, 1.3, 1.6.

### FR Coverage Map

```
FR1  : не в Epic 1 — авторизация (следующая нарезка, вне задания)
FR2  : не в Epic 1 — personal workspace; в Epic 1 не реализуется
FR3  : не в Epic 1 — общие workspace и приглашения
FR4  : не в Epic 1 — роли и авторизация workspace
FR5  : Epic 1 / Story 1.6 — частично: тип и производный заголовок в строке списка; редактор вне объёма
FR6  : Epic 1 / Story 1.6 — частично: тип CHECKLIST отображается в строке; поведение checklist вне объёма
FR7  : не в Epic 1 — эксклюзивное редактирование и серверное право
FR8  : Epic 1 / Stories 1.4, 1.5, 1.6 — частично: офлайн-чтение проекции из SQLite; запись и sync вне объёма
FR9  : не в Epic 1 — offline-черновики и конфликт версий
FR10 : Epic 1 / Story 1.6 — частично: дата updatedAt в строке; расписание и timezone вне объёма
FR11 : не в Epic 1 — recurring schedule
FR12 : не в Epic 1 — occurrence state
FR13 : Epic 1 / Stories 1.4, 1.5 — частично: колонка lifecycle и фильтр списка; корзина/restore/purge вне объёма
FR14 : Epic 1 / Story 1.4 — частично: форма components.schemas.Note как источник полей и типов проекции; генерация клиента и drift вне объёма
FR15 : не в Epic 1 — вложения

UX-DR1 : Epic 1 / Story 1.2
UX-DR2 : Epic 1 / Story 1.2
UX-DR3 : Epic 1 / Stories 1.2, 1.3
UX-DR4 : Epic 1 / Story 1.6
UX-DR5 : Epic 1 / Story 1.6
UX-DR6 : Epic 1 / Stories 1.2, 1.3, 1.6

NFR1 : Epic 1 / Story 1.6 (числа), Story 1.3 (методика)
NFR2 : Epic 1 / Story 1.3 (методика), Story 1.6 (числа)
NFR3 : Epic 1 / Story 1.1 (скрипт `ci` + четыре гейта), поддерживается всеми стори
NFR4 : Epic 1 / Stories 1.2, 1.3, 1.6
NFR5 : Epic 1 / Story 1.6
NFR6 : Epic 1 / все стори 1.1–1.6
```

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок из пустого репозитория

Пользователь открывает приложение без сети и видит длинный список своих заметок из локальной базы; каркас (Expo + строгий TypeScript, слои FSD под линтером границ, токены, обёртки HeroUI, SQLite-проекция, один CI-гейт, воспроизводимые замеры) готов принимать следующие эпики без переделки.

**FRs covered:** FR5 (частично), FR6 (частично), FR8 (частично), FR10 (частично), FR13 (частично), FR14 (частично).
**NFRs:** NFR1–NFR6.
**UX-DR:** UX-DR1–UX-DR6.
**Стори:** 6 (1.1–1.6).

### Epics 2+ — не нарезаются в этом проходе

Нарезка ограничена первым эпиком по заданию. Ниже — только границы, чтобы FR не выглядели забытыми; состав, порядок и стори этих эпиков здесь не проектируются:

- **FR1 (auth), FR2–FR4 (workspace, роли, приглашения)** — эпик(и) сессии и workspace; требуют `expo-secure-store` (AR13) и сетевого слоя, которого в Epic 1 нет.
- **FR7, FR9 (эксклюзивное редактирование, серверное право, offline-конфликты), FR5/FR6 в полном объёме (редактор, checklist)** — эпики контента; зависят от `shared/lib/content`, `shared/lib/realtime`, `protocol`, которых в Epic 1 нет.
- **FR10–FR12 (расписание и occurrence), FR13 в полном объёме (корзина/restore)** — эпики расписания и удаления.
- **FR15 (вложения)** — отложенная граница родительского AD-16.

## Epic 1: Walking skeleton — офлайн-список заметок

**Epic goal.** Сделать так, чтобы на чистом репозитории за один эпик появился работающий офлайн-экран со списком из 1000 заметок, а инженерные gates (типы, линт, границы слоёв, тесты) и замеры производительности были частью кода, а не обещанием.

**Что эпик доказывает (и что нет).** Доказывает: приложение собирается на закреплённом стеке, слои держат направление импортов, UI не знает о ките, список рисуется из SQLite без сети, числа холодного старта и скролла записаны. Не доказывает: синхронизацию, контент, редактирование, авторизацию — они вне объёма.

### Инварианты эпика (действуют на все стори)

1. **Один менеджер пакетов** — тот, который создаёт шаблон Expo; ровно один lockfile; второй менеджер не вводится.
2. **Точные пины** — версии ставятся `--save-exact` строго по приложению «Стек и пины». Изменение пина — отдельное решение, а не побочный эффект стори.
3. **Никаких пустых срезов** (AD-50): `widgets`, `features`, `entities` не создаются «на будущее»; `entities/note` появляется только в Story 1.6 и сразу непустым.
4. **Границы UI** (AD-52): `heroui-native` — только внутри `src/shared/ui`; провайдеры — только в `app/providers`.
5. **Границы цветов** (AD-53): hex/`rgb()` только в `tokens/`, сгенерированном `global.css` и сгенерированных токенах; в компонентах — только семантика.
6. **Чего в эпике нет** (жёстко): sync-движок, outbox, realtime, Yjs, редактор, авторизация, онбординг, TanStack Query, фоновые задачи, Sentry, `expo-secure-store`.
7. **Гейты.** Начиная с Story 1.1 каждая стори завершается зелёными `npx tsc --noEmit`, `npx oxlint`, `npx steiger`, `npx vitest run` (четыре гейта появляются в 1.1 и дальше не ломаются).
8. **Замеры — только в одном месте:** `_bmad-output/implementation-artifacts/measurements.md`. Числа в отчётах по стори не дублируются «своими» цифрами.
9. **Одна стори — один коммит** с id стори в сообщении (NFR6).
10. **Открытые вопросы Q-1…Q-4 не решаются** в этом эпике (см. приложение «Открытые вопросы и границы»).

---

### Story 1.1: Каркас приложения и четыре гейта (bootstrap)

**Цель.** Из пустого репозитория получить собирающееся Expo-приложение со строгим TypeScript, слоями FSD, линтером границ и одной командой, которая гоняет все четыре гейта.

**User story.** Как разработчик NoteSpaces, я хочу получить каркас приложения с одной командой проверки, чтобы каждая следующая стори проверялась одинаково и не тратила время на споры о структуре.

**Acceptance Criteria:**

**AC1** — **Given** пустой репозиторий (только `.agents/`, `_bmad/`, `_bmad-output/`, `.gitignore`),
**When** проект создан стандартным шаблоном Expo (SDK 58) и пины выставлены,
**Then** в корне есть `package.json` шаблона, `app.json`/`app.config.ts`, `tsconfig.json`, `metro.config.js`, `babel.config.js` и **ровно один** lockfile.
**And** менеджер пакетов — тот, которым создан шаблон; второго менеджера и второго lockfile нет.

**AC2** — **Given** созданный каркас,
**When** смотрю дерево проекта,
**Then** существуют `app/` (маршруты и будущие провайдеры), `src/pages/`, `src/shared/`.
**And** `src/widgets/`, `src/features/`, `src/entities/` **не созданы** (AD-50), даже пустыми файлами-заглушками.

**AC3** — **Given** маршрутизация Expo Router,
**When** приложение запускается,
**Then** `app/_layout.tsx` рендерит `Stack`, а `app/index.tsx` рендерит страницу `src/pages/notes-list`.
**And** страница импортируется только через публичный API среза (`@/pages/notes-list`), а не по внутреннему пути файла.

**AC4** — **Given** `tsconfig.json`,
**When** запускаю `npx tsc --noEmit`,
**Then** команда завершается с кодом 0.
**And** включён `strict: true`; настроены `paths` для алиаса `@/*`; в `strict`-наборе нет отключённых проверок, ослабляющих `null`-безопасность.

**AC5** — **Given** `oxlint` 1.93.0 и конфиг `.oxlintrc.json` в корне,
**When** запускаю `npx oxlint`,
**Then** команда завершается с кодом 0 на текущем дереве.
**And** искусственное нарушение (неиспользуемая переменная и/или `any` в `src/`) даёт **ненулевой** код возврата; после отката нарушения — снова 0.

**AC6** — **Given** `steiger` 0.10.0 и `steiger.config.ts`,
**When** запускаю `npx steiger`,
**Then** команда завершается с кодом 0 на текущем дереве.
**And** действует правило «`pages` и `widgets` не импортируют `shared/lib`»; искусственный импорт из `src/pages/notes-list` в `src/shared/lib/...` даёт **ненулевой** код возврата, а после отката — 0.

**AC7** — **Given** `vitest` 5.1.0 и `vitest.config.ts`,
**When** запускаю `npx vitest run`,
**Then** тесты проходят, и их минимум один — реальный тест модуля `src/shared/config/app.ts` (имя и версия приложения, которые использует страница-заглушка), а не пустой `it('ok')`.

**AC8** — **Given** четыре гейта,
**When** запускаю **одну** команду `ci` из `package.json` менеджером шаблона,
**Then** она последовательно (fail-fast) выполняет `tsc --noEmit`, `oxlint`, `steiger`, `vitest run` (`npm run ci` — пример для npm; если шаблон создал другой менеджер, команда та же по смыслу и через него).
**And** падение любого из четырёх шагов делает общий код возврата ненулевым; успех всех — нулевым.

**AC9** — **Given** закреплённый стек,
**When** проверяю `package.json`,
**Then** в нём точные версии (без `^`/`~`) для того, что установлено этой стори: `expo` 58.0.23, `react-native` 0.88.1, `react` 19.3.1, `typescript` 7.0.2, `expo-router` 58.0.30, `oxlint` 1.93.0, `steiger` 0.10.0, `vitest` 5.1.0.
**And** транзитивные пины шаблона (`expo-linking` 58.0.16, `react-native-screens` 4.30.1, `react-native-safe-area-context` 5.11.1) соответствуют закреплённому стеку; иных зависимостей эпика не добавлено.

**Файлы/пути:**
- `package.json`, lockfile (создаёт шаблон), `app.json`/`app.config.ts`, `tsconfig.json`, `metro.config.js`, `babel.config.js`
- `.oxlintrc.json`, `steiger.config.ts`, `vitest.config.ts`
- `app/_layout.tsx`, `app/index.tsx`
- `src/pages/notes-list/index.ts`, `src/pages/notes-list/ui/NotesListPage.tsx` (страница-заглушка: имя приложения из `shared/config` и текст «Список заметок появится в Story 1.6»)
- `src/shared/config/app.ts`, `src/shared/config/app.test.ts`, `src/shared/config/index.ts`
- `src/shared/ui/index.ts` (пока пустой публичный API без компонентов — единственный файл в `shared/ui`, чтобы срез существовал; компоненты появятся в 1.3)

**Проверка:**
```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
npm run ci          # менеджер шаблона; пример для npm
```
Плюс ручные пробы гейтов: искусственное нарушение для `oxlint` и `steiger` (AC5/AC6) — с фиксацией кодов возврата.

**Вне объёма:** токены, Uniwind/Tailwind, HeroUI, `expo-sqlite`, любой реальный экран, любые `widgets`/`features`/`entities`, сеть, `expo-secure-store`, Sentry, тесты компонентов, CI-провайдер (GitHub Actions и т.п.) — только локальный скрипт.

**AD-ссылки:** AD-50 (слои и публичные API, запрет пустых срезов), AR1/AR2/AR12/AR13, Q-2 (не решается).

---

### Story 1.2: Токены — один источник, две цели

**Цель.** Завести `tokens/tokens.json` как единственный источник палитры и генератор, который выдаёт `global.css` (`@theme` для Uniwind) и типизированные TS-объекты, с light/dark и маппингом переменных HeroUI.

**User story.** Как разработчик UI, я хочу получать CSS-переменные и TS-токены из одного JSON, чтобы цвет нельзя было задать «по месту» и темы не расходились.

**Acceptance Criteria:**

**AC1** — **Given** файл `tokens/tokens.json`,
**When** читаю его,
**Then** в нём есть примитивы нейтрали (шаги 50–900) и акцента (шаги 50–900), поддержка альфа-суффикса (`accent-500-60` = 60 % непрозрачности),
**And** семантика `bg`, `surface`, `surface-raised`, `text`, `text-muted`, `border`, `accent`, `on-accent`, `danger`, `success` — каждое значение отдельно для `light` и `dark`, и каждое ссылается на примитив, а не на hex.
**And** в файле есть `_meta.todo`, фиксирующий: палитра временная, цвета Figma не получены (UX-DR1).

**AC2** — **Given** `scripts/gen-tokens.mjs` и скрипт `tokens:gen`,
**When** запускаю `npm run tokens:gen`,
**Then** генерируются ровно две цели: `global.css` (блок `@theme` с CSS-переменными примитивов и семантики + блок тёмной темы) и `src/shared/ui/tokens/tokens.generated.ts` (типизированные объекты с литеральными типами ключей, включая `tokens.light.surface` и `tokens.dark.surface`).
**And** оба файла помечены как сгенерированные (шапка «do not edit»), а генератор не пишет ничего вне этих двух путей.

**AC3** — **Given** сгенерированные файлы,
**When** запускаю `npm run tokens:gen` второй раз,
**Then** содержимое файлов не меняется (`git diff` пуст) — генерация идемпотентна и детерминирована (порядок ключей стабилен).

**AC4** — **Given** семантический слой,
**When** компонент использует цвет,
**Then** он использует семантический токен (через класс Uniwind или `src/shared/ui/tokens`), а не примитив напрямую и не hex.
**And** `src/shared/ui/tokens/index.ts` экспортирует семантику как основной API, примитивы — как внутренний слой с явной пометкой.

**AC5** — **Given** имена переменных HeroUI,
**When** смотрю `global.css`,
**Then** объявлены как минимум `--background`, `--foreground`, `--accent`, `--accent-foreground` (и, если требуются китом, `--border`, `--danger`, `--success`), и каждое значение — ссылка на нашу семантическую переменную отдельно для light и dark (UX-DR3).
**And** ни один маппинг HeroUI не задаёт собственный hex.

**AC6** — **Given** токены как данные,
**When** запускаю `npx vitest run`,
**Then** тесты токенов проверяют: обе темы содержат все семантические ключи; каждая семантика ссылается на существующий примитив; контраст пар `text`/`bg`, `text-muted`/`surface`, `on-accent`/`accent` в обеих темах ≥ 4.5:1.
**And** тест контраста считает коэффициент по WCAG-формуле в самом тесте, без внешней зависимости.

**AC7** — **Given** Uniwind 1.13.2 и Tailwind CSS 4.3.5,
**When** запускаю приложение,
**Then** `metro.config.js` сконфигурирован для Uniwind (`withUniwindConfig`, `cssEntryFile: './global.css'`), `global.css` импортируется в `app/_layout.tsx`, приложение собирается и стартует.
**And** переключение системной темы (light/dark) даёт валидные цвета в обеих темах: ни одна семантическая переменная не остаётся неопределённой (проверяется на устройстве/эмуляторе; способ фиксируется в отчёте по стори).

**AC8** — **Given** границы цвета,
**When** выполняю `rg -n "#[0-9a-fA-F]{3,8}" src app` и исключаю `tokens/` и `global.css`,
**Then** совпадений нет (UX-DR6).
**And** `package.json` содержит точные пины `uniwind` 1.13.2, `tailwindcss` 4.3.5, `tailwind-variants` 3.3.1 (+ `tailwind-merge` 3.7.0).

**Файлы/пути:**
- `tokens/tokens.json`
- `scripts/gen-tokens.mjs`
- `global.css` (сгенерирован)
- `src/shared/ui/tokens/tokens.generated.ts` (сгенерирован), `src/shared/ui/tokens/index.ts`
- `src/shared/ui/tokens/__tests__/tokens.test.ts`, `src/shared/ui/tokens/__tests__/contrast.test.ts`
- `metro.config.js` (Uniwind), `app/_layout.tsx` (импорт `global.css`), `package.json` (скрипт `tokens:gen`, пины)

**Проверка:**
```
npm run tokens:gen
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "#[0-9a-fA-F]{3,8}" src app       # вне tokens/ и global.css — пусто
npm run ci
```
Windows-эквивалент для grep: `Get-ChildItem -Recurse src,app -Include *.ts,*.tsx | Select-String '#[0-9a-fA-F]{3,8}'`.

**Вне объёма:** компоненты и `heroui-native` (Story 1.3), импорт палитры из Figma, типографика/спейсинг/радиусы (в эпике только цвета), тёмная тема как пользовательская настройка (только системная), тема для веб-таргета.

**AD-ссылки:** AD-53 (два уровня, один источник, обе цели генерации, маппинг HeroUI), AD-52 (стилизация классами), UX-DR1, UX-DR2, UX-DR3, UX-DR6.

---

### Story 1.3: HeroUI за `shared/ui`, провайдеры и методика замеров

**Цель.** Провести спайк HeroUI Native: провайдеры в `app/providers`, обёртки в `shared/ui`, ни один экран не импортирует кит напрямую; зафиксировать воспроизводимую методику замеров и первый замер холодного старта.

**User story.** Как разработчик UI, я хочу получить тонкий слой обёрток над HeroUI и честный замер его стоимости, чтобы кит можно было заменить или выбросить, не переписывая экраны.

**Acceptance Criteria:**

**AC1** — **Given** закреплённый стек,
**When** устанавливаю зависимости спайка,
**Then** в `package.json` точные пины: `heroui-native` 1.0.11, `react-native-reanimated` 4.7.1, `react-native-gesture-handler` 3.5.0, `react-native-worklets` 0.13.1, `react-native-svg` 15.16.1.
**And** `babel.config.js` и `metro.config.js` настроены так, как требуют `heroui-native` 1.0.11 и `uniwind` 1.13.2 (порядок плагинов, worklets, css-entry); точный конфиг фиксируется в отчёте по стори.

**AC2** — **Given** `app/providers`,
**When** приложение стартует,
**Then** `app/providers/index.tsx` экспортирует `AppProviders`, включающий `GestureHandlerRootView` и `HeroUINativeProvider` (порядок вложенности — по документации кита),
**And** `app/_layout.tsx` оборачивает `Stack` в `AppProviders`; провайдеров кита больше нигде нет.

**AC3** — **Given** `src/shared/ui`,
**When** смотрю публичный API (`src/shared/ui/index.ts`),
**Then** экспортируются минимум `Box`, `Text`, `Button`, `Screen`,
**And** каждый — наша обёртка: снаружи не протекают типы и пропсы `heroui-native`, варианты описаны через `tailwind-variants`, цвета — только семантические токены, классы — только Tailwind/Uniwind.
**And** ни один файл вне `src/shared/ui` не содержит `StyleSheet.create`.

**AC4** — **Given** запрет прямых импортов кита,
**When** выполняю `rg -n "heroui-native" app src` и исключаю совпадения внутри `src/shared/ui/`,
**Then** результат пуст (NFR4).
**And** обратное неверно: `src/shared/ui` **обязан** импортировать кит (иначе AC3 не выполнен).

**AC5** — **Given** страница-заглушка из Story 1.1,
**When** она переведена на обёртки,
**Then** она использует `Screen`/`Box`/`Text` из `@/shared/ui` и не содержит ни hex, ни `StyleSheet`, ни прямых импортов кита.
**And** страница по-прежнему рендерится на устройстве/эмуляторе в обеих темах.

**AC6** — **Given** необходимость воспроизводимых замеров,
**When** открываю `_bmad-output/implementation-artifacts/measurements.md`,
**Then** файл создан и содержит раздел **«Методика»** с: точной моделью устройства/эмулятора (модель, версия ОС, API level, ABI), типом сборки (release; dev допускается только с явной пометкой и указанием причины), определением холодного старта (процесс не запущен → первый кадр списка), числом запусков (n ≥ 5, первый отбрасывается), метриками (медиана и p90), дословными командами замера (`adb shell am start -W -n <pkg>/.MainActivity` для Android; альтернатива для iOS), критерием приёмки (медиана холодного старта ≤ 2000 мс),
**And** там же раздел **«Методика скролла 1000 строк»** (сценарий флингов ≥ 30 с, `adb shell dumpsys gfxinfo` с `framestats` до/после, метрики: доля кадров > 16.6 мс и > 33 мс, критерий ≤ 1 % кадров > 33 мс), хотя сами числа появятся в Story 1.6.

**AC7** — **Given** та же методика,
**When** выполняю замер холодного старта каркаса с провайдерами,
**Then** в `measurements.md` появляется раздел «S1.3 — холодный старт каркаса с провайдерами HeroUI»: дата, коммит, устройство/сборка, не менее 5 запусков, медиана, p90, вердикт относительно критерия,
**And** превышение критерия не «принимается молча»: оно записывается как риск спайка (нужно решение о ките), а не как успех.

**AC8** — **Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger`, `npx vitest run`,
**Then** все четыре зелёные (новых тестов стори не добавляет: она про слой UI, а не про логику).
**And** `npx steiger` не ругается на импорт `shared/ui` из `pages` (направление вниз разрешено).

**Файлы/пути:**
- `app/providers/index.tsx`, `app/_layout.tsx`
- `src/shared/ui/index.ts`, `src/shared/ui/box/*`, `src/shared/ui/text/*`, `src/shared/ui/button/*`, `src/shared/ui/screen/*` (каждый — с `index.ts`)
- `src/pages/notes-list/ui/NotesListPage.tsx` (перевод на обёртки)
- `babel.config.js`, `metro.config.js`, `package.json`
- `_bmad-output/implementation-artifacts/measurements.md` (создан)

**Проверка:**
```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "heroui-native" app src          # вне src/shared/ui — пусто
rg -n "StyleSheet.create" app src      # вне src/shared/ui — пусто
npm run ci
```
Плюс замер: `adb shell am start -W -n <pkg>/.MainActivity` ×5 (release) с записью в `measurements.md`.

**Вне объёма:** список, FlashList, скелетоны, SQLite, реальные данные, дизайн-система (полный набор компонентов), замена кита, замер скролла (методика — здесь, числа — Story 1.6), кастомная тема кита сверх маппинга токенов.

**AD-ссылки:** AD-52 (обёртки, провайдеры, условное принятие кита, спайк), AD-50 (направление импортов), AD-39 (секреты/логи — не появляются), NFR4, NFR1/NFR2 (методика).

---

### Story 1.4: SQLite — соединение, WAL и версионированные миграции

**Цель.** Завести единственное локальное хранилище: `expo-sqlite` в режиме WAL, версионированные миграции только вперёд, схему `notes` и `sync_state` по контракту, драйвер, позволяющий гонять тесты в vitest без нативной части.

**User story.** Как разработчик, я хочу, чтобы локальная база создавалась и обновлялась предсказуемо и проверяемо, чтобы список читал проекцию, а не сеть, и чтобы схема не разъезжалась между устройствами.

**Acceptance Criteria:**

**AC1** — **Given** `expo-sqlite` 58.0.15 и `src/shared/lib/storage`,
**When** импортирую публичный API среза,
**Then** доступны `openAppDatabase()` (единственное ленивое соединение на процесс) и типы `Db`, `SqlDriver`, `SchemaNewerThanAppError`.
**And** соединение создаётся один раз; повторный вызов возвращает тот же экземпляр.

**AC2** — **Given** тестовое окружение,
**When** смотрю драйверы,
**Then** есть `SqlDriver` (минимальный интерфейс: `exec`, `run`, `getAll`, `withExclusiveTransaction`), реализация `expoDriver` для приложения и `nodeDriver` для тестов на `node:sqlite` (Node 24),
**And** новых зависимостей для тестов не добавлено; если `node:sqlite` в закреплённой Node требует флага, флаг добавляется в тестовый скрипт, а не в виде новой библиотеки.

**AC3** — **Given** открытие базы,
**When** соединение установлено,
**Then** выполняется `PRAGMA journal_mode = WAL` и `PRAGMA busy_timeout = 5000`.
**And** тест подтверждает: `PRAGMA journal_mode` возвращает `wal`.

**AC4** — **Given** правило AD-25 о транзакциях,
**When** выполняю `rg -n "withTransactionAsync" src app`,
**Then** совпадений нет: используется только `withExclusiveTransactionAsync` (обёртка драйвера).

**AC5** — **Given** пустая база,
**When** открываю её,
**Then** миграции применяются в порядке версий, `PRAGMA user_version` = 1, и созданы таблицы `notes`, `sync_state`.
**And** повторное открытие той же базы не выполняет миграцию второй раз и не меняет схему.

**AC6** — **Given** база с `user_version` выше известной приложению,
**When** открываю её,
**Then** выбрасывается `SchemaNewerThanAppError` (fail-fast), база **не** откатывается и **не** модифицируется.
**And** миграции описаны только «вперёд»: нет `down`-миграций и нет кода, понижающего версию.

**AC7** — **Given** схема v1,
**When** смотрю `PRAGMA table_info(notes)`,
**Then** колонки ровно: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL`, `title TEXT NULL`, `type TEXT NOT NULL`, `lifecycle TEXT NOT NULL`, `note_generation INTEGER NOT NULL`, `version INTEGER NOT NULL`, `raw_json TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
**And** ни одной колонки «на будущее» нет (в частности, нет outbox/Yjs/курсорных таблиц).

**AC8** — **Given** пагинация списка,
**When** смотрю индексы `notes`,
**Then** существует индекс `idx_notes_workspace_updated` по `(workspace_id, updated_at DESC, id DESC)`,
**And** тест на `PRAGMA index_list('notes')` это подтверждает.

**AC9** — **Given** таблица `sync_state`,
**When** смотрю схему,
**Then** она соответствует spine: `user_id TEXT PRIMARY KEY`, `cursor TEXT NULL`, `watermark TEXT NULL`, `authorization_generation INTEGER NOT NULL DEFAULT 0`.
**And** таблица создаётся **пустой**; никакой логики синхронизации, разбора курсора или записи в неё в эпике нет.

**AC10** — **Given** тесты,
**When** запускаю `npx vitest run`,
**Then** проходят минимум три теста миграций на `nodeDriver`: «с нуля → v1», «повторное открытие → no-op», «версия выше известной → ошибка»,
**And** тесты не требуют устройства, нативного модуля и сети.

**Файлы/пути:**
- `src/shared/lib/storage/db/driver.ts`, `.../db/expoDriver.ts`, `.../db/nodeDriver.ts`, `.../db/openDatabase.ts`
- `src/shared/lib/storage/migrations/0001_init.ts`, `.../migrations/migrate.ts`, `.../migrations/index.ts`
- `src/shared/lib/storage/index.ts` (публичный API)
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts`
- `vitest.config.ts` (окружение node, при необходимости флаг `node:sqlite`)

**Проверка:**
```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "withTransactionAsync" src app    # пусто
npm run ci
```

**Вне объёма:** репозиторий и любые запросы к `notes` (Story 1.5), сид (Story 1.5), UI (Story 1.6), таблицы outbox/Yjs/occurrence/schedule, `PRAGMA foreign_keys`, очистка и удаление базы, шифрование/SQLCipher (AD-37), миграции v2+.

**AD-ссылки:** AD-25 (одно хранилище, WAL, эксклюзивные транзакции, миграции только вперёд, целостность на репозиториях), AD-38 (`raw_json` для неизвестных полей), AD-15/AR6 (форма `Note` как источник колонок), AD-37 (защита at rest — песочница ОС, SQLCipher не вводится), FR13 (колонка `lifecycle`), FR14 (частично).

---

### Story 1.5: Репозиторий заметок и офлайн-сид на 1000 заметок

**Цель.** Дать списку пагинированное чтение проекции и наполнить базу детерминированным офлайн-сидом из 1000 заметок, чтобы длинный список можно было проверять и замерять без сети.

**User story.** Как разработчик, я хочу читать заметки страницами из локальной базы и иметь воспроизводимый набор из 1000 заметок, чтобы экран списка и замеры проверялись одинаково на любой машине.

**Acceptance Criteria:**

**AC1** — **Given** репозиторий `src/shared/lib/storage/repositories/notesRepository.ts`,
**When** вызываю `listByWorkspace(workspaceId, { limit, cursor })`,
**Then** получаю `{ rows, nextCursor }`, строки идут по `updated_at DESC, id DESC`, `limit` по умолчанию 50 и ограничен диапазоном 1…200,
**And** `nextCursor` — непрозрачный для вызывающего keyset-курсор из `(updated_at, id)` последней строки; на последней странице `nextCursor === null`.

**AC2** — **Given** 1000 заметок в одном workspace,
**When** прохожу все страницы по 50,
**Then** получаю ровно 20 страниц и 1000 уникальных `id`: ни одного дубликата и ни одного пропуска,
**And** порядок стабилен между проходами, включая строки с одинаковым `updated_at` (разрешение по `id`).

**AC3** — **Given** две таблицы `notes` с разными `workspace_id`,
**When** вызываю `listByWorkspace` и `count` для одного workspace,
**Then** возвращаются только его строки,
**And** `count(workspaceId)` возвращает число строк, совпадающее с суммой всех страниц.

**AC4** — **Given** колонка `lifecycle`,
**When** вызываю `listByWorkspace` без явного фильтра,
**Then** по умолчанию возвращаются только `READY` (AD-46: `PURGING` в обычных списках не показывается), и `count` использует тот же фильтр,
**And** явный фильтр `lifecycle: 'TOMBSTONED'` возвращает только tombstone-строки (корзины в эпике нет — это проверка фильтра, а не UI).

**AC5** — **Given** форма `Note` из `components.schemas.Note`,
**When** смотрю тип `NoteProjection`,
**Then** он содержит `id`, `workspaceId`, `type` (`TEXT | CHECKLIST`), `lifecycle`, `noteGeneration`, `version`, `updatedAt` и `title: string | null` + `rawJson`,
**And** маппинг JSON(camelCase) ↔ SQL(snake_case) живёт в одном модуле; неизвестные поля сохраняются в `raw_json` и не теряются при повторной записи той же строки (AD-38).

**AC6** — **Given** сид `seedNotes(db, { workspaceId, count })`,
**When** запускаю его с `count = 1000`,
**Then** в workspace `A` появляются 1000 `READY`-заметок и в workspace `B` — 10 заметок (для проверки скоупинга), всё одной эксклюзивной транзакцией (чанки по 200),
**And** сид детерминирован: фиксированный PRNG-сид, без `Math.random()` и `Date.now()` в генерации данных; повторный запуск идемпотентен (второй прогон оставляет 1000 и 10 строк, без дублей).

**AC7** — **Given** AD-47 (заголовок существует только для скачанного контента),
**When** смотрю данные сида,
**Then** у каждой третьей заметки `title` задан, у остальных `title IS NULL` — так воспроизводятся обе ветки строки списка (реальный заголовок и детерминированный плейсхолдер),
**And** в коде сида стоит комментарий: это dev-фикстура, в production-пути `title` пишет только контентный слой (AD-26, вне эпика).

**AC8** — **Given** доступность сида,
**When** открываю dev-маршрут `app/dev-seed.tsx`,
**Then** там есть кнопка «Заполнить 1000 заметок» и текст результата (сколько строк, сколько времени), и запуск работает офлайн — без сети и без нативных разрешений,
**And** при `!__DEV__` маршрут сразу редиректит и **ничего** не пишет в базу.

**AC9** — **Given** тесты,
**When** запускаю `npx vitest run`,
**Then** проходят тесты репозитория на `nodeDriver`: пагинация 1000 строк, граница равных `updated_at`, `count`, скоупинг по workspace, фильтр `lifecycle`, идемпотентность сида,
**And** публичный API `storage` содержит только `listByWorkspace`, `count`, `insertMany` (для сида) — ничего «на будущее» (AD-50).

**Файлы/пути:**
- `src/shared/lib/storage/repositories/notesRepository.ts`, `.../repositories/types.ts`
- `src/shared/lib/storage/seed/seedNotes.ts`, `.../seed/fixtures.ts`
- `src/shared/lib/storage/index.ts` (публичный API)
- `src/shared/lib/storage/repositories/__tests__/notesRepository.test.ts`, `.../seed/__tests__/seedNotes.test.ts`
- `app/dev-seed.tsx` (dev-маршрут)

**Проверка:**
```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
npm run ci
```
Плюс ручная проверка: открыть `/dev-seed` на устройстве/эмуляторе в авиарежиме, заполнить, убедиться, что повторный запуск не дублирует строки.

**Вне объёма:** экран списка (Story 1.6), sync/outbox/realtime/Yjs, создание/изменение/удаление заметок из UI, выборки по расписанию, поиск, корзина, prefetch контента (AD-47) — только плейсхолдер, запись `title` из контентного слоя.

**AD-ссылки:** AD-25/AR8 (целостность и порядок на репозитории), AD-26/AR7 (`title` — производная, сид помечен как фикстура), AD-38 (`raw_json`), AD-46 (фильтр `lifecycle`), AD-47 (плейсхолдер), AD-50 (публичный API без «запаса»), FR8, FR13, FR14.

---

### Story 1.6: Экран списка — виртуализированный офлайн-список и замеры 1000 строк

**Цель.** Показать пользователю офлайн реальный список из 1000 заметок: виртуализированный, со строкой (заголовок или плейсхолдер, тип, дата) и скелетонами на первом чтении; снять и записать замеры холодного старта и скролла.

**User story.** Как пользователь, я хочу открыть приложение без сети и увидеть свои заметки длинным списком, который листается без рывков, чтобы работать с заметками там, где связи нет.

**Acceptance Criteria:**

**AC1** — **Given** маршрут `app/index.tsx`,
**When** приложение запускается,
**Then** открывается страница `src/pages/notes-list`, и список отрисован через `@shopify/flash-list` 2.3.3 (`FlashList`)
**And** в `package.json` точный пин `@shopify/flash-list` 2.3.3.

**AC2** — **Given** проекция в SQLite,
**When** строка списка рендерится,
**Then** она показывает: `title`, если он не `NULL`, иначе детерминированный плейсхолдер, построенный из типа и даты (AD-47); тип (`TEXT` / `CHECKLIST`); дату из `updated_at` в локали `ru`,
**And** пустая строка вместо заголовка не появляется ни при каких данных.

**AC3** — **Given** границы UI,
**When** смотрю код страницы и строки,
**Then** цвета приходят только из семантических токенов, ни одного hex/`rgb()`, ни одного `StyleSheet.create` вне `src/shared/ui`,
**And** ни одного импорта `heroui-native` вне `src/shared/ui` (NFR4).

**AC4** — **Given** правило «pages не импортируют shared/lib» (Story 1.1),
**When** смотрю импорты `src/pages/notes-list`,
**Then** страница импортирует данные и UI строки только из `@/entities/note`,
**And** `src/entities/note` — **непустой** срез с публичным API: `useNotesList`, `NoteListRow`, `NoteListRowSkeleton`, тип `NoteProjection`; он один имеет право обращаться к `shared/lib/storage` (AD-41/AD-50).

**AC5** — **Given** 1000 заметок в базе,
**When** открываю список,
**Then** первая страница — 50 строк, догрузка следующих 50 происходит по достижению конца списка, скелетон-плейсхолдеры показываются только в хвосте при догрузке,
**And** прокрутка до конца списка проходится без дублей и без «прыжков» (ключ строки — `id`).

**AC6** — **Given** пустая база или ещё не прочитанная первая страница,
**When** экран открывается,
**Then** отображается не менее 8 скелетон-строк (UX-DR5), а не пустой экран и не текст «нет заметок»,
**And** после чтения: либо строки, либо пустое состояние текстом; мигания «пусто → данные → пусто» нет.

**AC7** — **Given** требование офлайна (NFR5),
**When** выполняю `rg -n "fetch\(|XMLHttpRequest|axios|NetInfo" src app`,
**Then** совпадений нет,
**And** при отключённой сети (авиарежим) список из 1000 заметок открывается и листается; ни одного сетевого вызова за сессию экрана.

**AC8** — **Given** тесты,
**When** запускаю `npx vitest run`,
**Then** проходят тесты логики хука списка: первая страница; догрузка второй страницы без дублей; конец данных → `hasMore = false`; ошибка чтения → состояние `error` с повтором; пустая база → состояние `empty`,
**And** тесты используют фейковый репозиторий и не требуют нативного рендера (в закреплённом стеке нет `react-test-renderer`/`@testing-library/react-native`; логика хука выделена в чистое ядро, причина зафиксирована в отчёте по стори).

**AC9** — **Given** методика из Story 1.3,
**When** выполняю замеры на сиде из Story 1.5,
**Then** в `measurements.md` добавляется раздел «S1.6 — холодный старт с 1000 заметок»: не менее 5 запусков, медиана и p90, устройство/сборка/дата/коммит, вердикт относительно критерия ≤ 2000 мс,
**And** раздел «S1.6 — скролл 1000 строк»: сценарий флингов ≥ 30 с, доля кадров > 16.6 мс и > 33 мс, вердикт относительно критерия ≤ 1 % кадров > 33 мс.
**And** превышение критерия записывается как риск с числом, а не как «приемлемо».

**AC10** — **Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger`, `npx vitest run`,
**Then** все четыре зелёные,
**And** `npm run ci` (менеджер шаблона) завершается с кодом 0 на полном дереве эпика.

**Файлы/пути:**
- `app/index.tsx`
- `src/pages/notes-list/index.ts`, `.../ui/NotesListPage.tsx`, `.../ui/NotesListEmpty.tsx`
- `src/entities/note/index.ts`, `.../model/types.ts`, `.../model/notesListState.ts`, `.../model/useNotesList.ts`, `.../ui/NoteListRow.tsx`, `.../ui/NoteListRowSkeleton.tsx`
- `src/entities/note/model/__tests__/notesListState.test.ts`, `.../model/__tests__/useNotesList.test.ts`
- `src/shared/ui/skeleton/*` (обёртка скелетона над китом), `src/shared/ui/index.ts`
- `_bmad-output/implementation-artifacts/measurements.md` (дополнен)

**Проверка:**
```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "heroui-native" app src          # вне src/shared/ui — пусто
rg -n "#[0-9a-fA-F]{3,8}" src app      # вне tokens/ и global.css — пусто
rg -n "fetch\(|XMLHttpRequest|axios|NetInfo" src app   # пусто
rg -n "StyleSheet.create" app src      # вне src/shared/ui — пусто
npm run ci
```
Плюс замеры по методике `measurements.md` (холодный старт ×5, скролл ≥30 с).

**Вне объёма:** sync, outbox, realtime, Yjs, редактор, авторизация, онбординг, TanStack Query; создание/удаление заметок; поиск; корзина и restore; расписание и occurrence; prefetch контента (AD-47) — только плейсхолдер; pull-to-refresh и любая сеть; виджеты и фичи (`widgets`, `features` остаются несозданными).

**AD-ссылки:** AD-24 (экран рисуется из БД без сети), AD-41/AD-47 (три владельца состояния, плейсхолдер заголовка), AD-50 (слои и публичные API, `entities/note`), AD-51 (нет TanStack Query), AD-52 (обёртки и запрет прямых импортов кита), AD-53 (только семантика), AD-46 (`READY`-фильтр), FR5, FR6, FR8, FR10, NFR1, NFR2, NFR4, NFR5, UX-DR4, UX-DR5.

---

## Приложение A. Стек и пины

Пины точные (`--save-exact`). Стори устанавливают только то, что им нужно; установка «про запас» запрещена.

| Пакет | Версия | Ставится в стори |
| --- | --- | --- |
| expo | 58.0.23 | 1.1 |
| react-native | 0.88.1 | 1.1 |
| react / @types/react | 19.3.1 / 19.3.0 | 1.1 |
| typescript | 7.0.2 | 1.1 |
| expo-router | 58.0.30 | 1.1 |
| expo-linking | 58.0.16 | 1.1 (шаблон) |
| react-native-screens | 4.30.1 | 1.1 (шаблон) |
| react-native-safe-area-context | 5.11.1 | 1.1 (шаблон) |
| oxlint | 1.93.0 | 1.1 |
| steiger | 0.10.0 | 1.1 |
| vitest | 5.1.0 | 1.1 |
| uniwind | 1.13.2 | 1.2 |
| tailwindcss | 4.3.5 | 1.2 |
| tailwind-variants / tailwind-merge | 3.3.1 / 3.7.0 | 1.2 |
| heroui-native | 1.0.11 | 1.3 |
| react-native-reanimated | 4.7.1 | 1.3 |
| react-native-gesture-handler | 3.5.0 | 1.3 |
| react-native-worklets | 0.13.1 | 1.3 |
| react-native-svg | 15.16.1 | 1.3 |
| expo-sqlite | 58.0.15 | 1.4 |
| @shopify/flash-list | 2.3.3 | 1.6 |
| expo-secure-store | 58.0.2 | **не ставится в Epic 1** (эпик авторизации) |

Node.js для тестов — 24.x (минимум 24.3). Менеджер пакетов — тот, который создаёт шаблон Expo; второй не вводится.

## Приложение B. Открытые вопросы и границы (не решаются в эпике)

| Вопрос | Что это значит для эпика | Как учтено |
| --- | --- | --- |
| **Q-1** — как клиент получает заголовок неоткрытой заметки | **Закрыт после Epic 1:** контракт 1.1.0 содержит `GET /notes/{noteId}/content`; принят AD-54 (bootstrap по HTTP, prefetch окном). В Epic 1 сети не было, поэтому нарезка стори не менялась. | Строка списка показывает `title` из проекции или плейсхолдер (AD-47); prefetch реализуется в эпике контента по AD-54. |
| **Q-2** — TypeScript 7.0.2 vs откат на 5.9.x | **Закрыт в Epic 1:** `tsc --noEmit` на 7.0.2, oxlint, vitest, `expo export` и release-сборка прошли. | Остаёмся на 7.0.2; второй компилятор не вводится. |
| **Q-3** — вытеснение контента при переполнении | **Закрыт после Epic 1:** AD-55 задаёт бюджет 64 MiB, LRU, защиту `acked = 0`/`quarantined = 1`/outbox. | Политика не реализуется в эпике; бюджет и вытеснение — в AD-55. |
| **Q-4** — кто владеет пакетом `protocol` | В эпике нет `protocol`/`realtime`. | Не реализуется. |

Состояние после Epic 1: Q-1 закрыт AD-54, Q-2 закрыт спайком TypeScript 7.0.2, Q-3 закрыт AD-55 (бюджет и вытеснение контента), Q-4 ждёт web/PWA-клиента.

Дополнительно зафиксировано как вопросы (не решались):

- **Q-a (новый, к архитектуре).** `pages` не имеют права импортировать `shared/lib` (AD-41/AD-50, правило Steiger), а читать проекцию из SQLite нужно уже в первом эпике; `widgets`/`features`/`entities` при этом запрещено создавать пустыми. В нарезке принято минимальное совместимое решение: `src/entities/note` создаётся в Story 1.6 как **непустой** срез (модель + хук + UI строки), страница импортирует только его. Если владелец архитектуры считает, что первый эпик должен обойтись без `entities`, это меняет AD-50 или правило Steiger — решение не принято здесь.
- **Q-b (новый, к инструментам).** `steiger` 0.10.0 в закреплённом стеке указан без FSD-плагина (`@feature-sliced/steiger-plugin` в пинах нет). Стори 1.1 обязана получить работающее правило «pages/widgets не импортируют shared/lib» без добавления зависимостей сверх стека; если это невозможно без плагина — эскалация, а не тихая установка.
- **Q-c (новый, к тестовой инфраструктуре).** В закреплённом стеке нет `react-test-renderer`/`@testing-library/react-native`, поэтому тесты хука списка проверяют выделенное чистое ядро (редьюсер/лоадер), а не смонтированный компонент. Если нужен именно mounted-тест, это расширение стека — отдельное решение.
