---
type: prd
status: final
title: "NoteSpaces Mobile — PRD (derived)"
project: notespaces-app
created: "2026-11-11"
derived: true
derivedFrom: "_bmad-output/initiative-notespaces/initiative-notespaces.md (notespaces-backend)"
---

# NoteSpaces Mobile — PRD (derived)

> **PRODUCTION NOTE — это производный артефакт.**
> В клиентском репозитории нет собственного PRD. Этот файл — дистилляция требований
> R1–R15, ограничений и критериев готовности из родительской инициативы
> `notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md`
> и описания первого эпика, выданного владельцем продукта.
> Источник истины по требованиям — инициатива; при расхождении побеждает инициатива,
> а расхождение фиксируется как открытый вопрос.
> UX-спецификации и Figma-палитра на момент создания отсутствуют (см. AD-53, TODO в токенах).
> Архитектурные решения: `Architecture.md` (производный от `ARCHITECTURE-SPINE.md`).

## 1. Product

**Продукт.** NoteSpaces — offline-first приложение заметок для нескольких платформ: личные и общие workspace, безопасное совместное редактирование при одновременной онлайн- и независимой офлайн-работе.

**Outcome.** Пользователь создаёт, планирует и совместно редактирует текстовые заметки и списки без потери изменений при разрывах сети или конкурентной работе.

**Первый эпик.** Walking skeleton мобильного клиента (Expo / React Native): от пустого репозитория до работающего офлайн-экрана с длинным списком заметок. Эпик — вертикальный срез каркаса, а не продуктовая функциональность целиком.

## 2. Requirements (R1–R15, унаследованы)

- **R1 — Password authentication.** Регистрация и вход по email и паролю; короткоживущий access token и ротируемый refresh token. *(Вне первого эпика.)*
- **R2 — Personal workspace.** При регистрации создаётся ровно один личный workspace; его нельзя удалить, передать или открыть другим. *(Вне первого эпика; для UI — инвариант.)*
- **R3 — Shared workspaces.** Неограниченное число общих workspace; приглашения на зарегистрированные и незарегистрированные email. *(Вне первого эпика.)*
- **R4 — Workspace authorization.** Роли Owner и Member; Owner управляет workspace и участниками, оба типа создают и редактируют заметки. *(Вне первого эпика; для UI — только роли.)*
- **R5 — Text notes.** Параграфы, H1, H2, bold, italic, underline, strike без произвольного HTML. *(Первый эпик: список читает `type` и `title`-производную; редактор вне объёма.)*
- **R6 — Checklist notes.** Упорядоченные элементы с текстом и checked/unchecked. *(Первый эпик: тип отображается в строке списка; поведение checklist вне объёма.)*
- **R7 — Collaborative content.** Несколько участников одновременно редактируют заметку онлайн без потери корректных изменений. *(Вне первого эпика.)*
- **R8 — Offline notes.** Клиент локально читает, создаёт, изменяет и удаляет заметки, checklist и schedule без сети и синхронизирует операции после reconnect. *(Первый эпик: офлайн-чтение длинного списка из локальной БД; запись и sync вне объёма.)*
- **R9 — Offline convergence.** Независимые офлайн-изменения сходятся через CRDT; конфликт metadata-поля не затирается молча. *(Вне первого эпика.)*
- **R10 — One-time schedule.** All-day дата в IANA timezone. *(Первый эпик: дата `updatedAt` в строке; расписание вне объёма.)*
- **R11 — Recurring schedule.** daily/weekly/monthly, interval, weekdays, завершение по дате/count, пропуск occurrence. *(Вне первого эпика.)*
- **R12 — Occurrence state.** Собственное состояние выполнения каждого occurrence. *(Вне первого эпика.)*
- **R13 — Recoverable deletion.** Tombstone + retention window. *(Вне первого эпика; `lifecycle` учитывается в схеме БД.)*
- **R14 — Contract.** OpenAPI 3.1 и AsyncAPI, версионируются и пригодны для генерации клиентов. *(Первый эпик: форма `Note` используется как источник полей проекции.)*
- **R15 — Future media boundary.** Архитектура допускает вложения, их загрузка и UI не входят в первый этап. *(Вне первого эпика.)*

## 3. Constraints (унаследованы)

- Backend и realtime — Cloudflare Workers + SQLite-backed Durable Objects; доменные данные первого этапа в D1.
- Контент заметки в MVP без E2EE; TLS + шифрование платформы at rest.
- Операции workspace, membership, invitation и password sign-in требуют сети.
- Клиенты первого этапа — TypeScript: web/PWA и React Native/Expo; локальная БД обязательна.
- API и realtime-контракты меняются атомарно с поведением backend и проходят drift-проверку.
- Стек клиента закреплён архитектурой (см. §6); отклонения — только через явное решение.

## 4. Scope первого эпика (walking skeleton)

Эпик обязан уложиться ровно в этот объём:

1. **Bootstrap.** Expo + TypeScript strict; `app/` (маршруты Expo Router), `src/pages`, `src/shared`; oxlint, tsc; конфиг steiger с правилом «pages и widgets не импортируют shared/lib»; один CI-скрипт на всё. Пустые `widgets`/`features`/`entities` не создавать (AD-50).
2. **Токены (AD-53).** `tokens/tokens.json` с временной палитрой (нейтраль + акцент; цвета Figma ещё не пришли — TODO); генератор в `global.css` (`@theme`) и в TS-объекты; light/dark; маппинг переменных HeroUI.
3. **Спайк HeroUI (AD-52).** Провайдеры в `app/providers`; обёртки в `shared/ui`; ни один экран не импортирует `heroui-native` напрямую; замер холодного старта и скролла на 1000 строк; методика и числа — в отчёт.
4. **Хранилище (AD-25).** `expo-sqlite`, WAL, версионированные миграции; таблицы `notes` (`id`, `workspace_id`, `title`, `type`, `lifecycle`, `note_generation`, `version`, `raw_json`, `updated_at`) и `sync_state`; репозиторий с пагинированным `listByWorkspace` и `count`; сид на 1000 заметок офлайн.
5. **Экран списка (R5/R8, AD-47).** Виртуализированный список; строка — заголовок-плейсхолдер, тип, дата; скелетоны при пустом сторе; чтение только из SQLite, ни одного сетевого вызова.
6. **Тесты.** Миграции, репозиторий, хук списка.

### Non-goals первого эпика (жёстко)

Sync-движок, outbox, realtime, Yjs, редактор, авторизация, онбординг, TanStack Query (AD-51). Ни одного hex в компонентах. Ни одного импорта `heroui-native` вне `shared/ui`.

## 5. NFR / Definition of Done эпика

- **NFR1 — Cold start.** Холодный старт с 1000 заметок открывает список; замер и числа в отчёте.
- **NFR2 — Scroll.** Скролл 1000 строк без заметных пропусков кадров; методика и результат в отчёте.
- **NFR3 — Gates.** Одна команда гоняет `tsc --noEmit`, `oxlint`, `steiger`, `vitest` — все зелёные.
- **NFR4 — Boundary proof.** `grep` подтверждает: ни одного импорта `heroui-native` вне `shared/ui` и ни одного hex вне токенов (вывод в отчёте).
- **NFR5 — Offline.** Экран списка читает только SQLite; сетевых вызовов на экране нет.
- **NFR6 — Traceability.** Каждая стори коммитится отдельно с её id в сообщении; отчёт по стори — что сделано, что проверено, отклонения, вопросы.

## 6. Stack (закреплён, менять нельзя)

TypeScript 7.0.2; Expo SDK 58 (`expo` 58.0.23); React Native 0.88.1; React / @types/react 19.3.1 / 19.3.0; Expo Router 58.0.30; expo-linking 58.0.16; react-native-screens 4.30.1; react-native-safe-area-context 5.11.1; expo-sqlite 58.0.15; expo-secure-store 58.0.2; heroui-native 1.0.11; uniwind 1.13.2; tailwindcss 4.3.5; tailwind-variants / tailwind-merge 3.3.1 / 3.7.0; react-native-reanimated 4.7.1; react-native-gesture-handler 3.5.0; react-native-worklets 0.13.1; react-native-svg 15.16.1; @shopify/flash-list 2.3.3; steiger 0.10.0; oxlint 1.93.0; vitest 5.1.0.

Менеджер пакетов — тот, который создаёт шаблон Expo. Второй менеджер не вводить.

## 7. Contract input — `Note`

Из `notespaces-backend/contracts/openapi.yaml` (components.schemas.Note), поля проекции:

| JSON | Тип | Обязательное | SQLite |
| --- | --- | --- | --- |
| `id` | Ulid | да | `id TEXT PK` |
| `workspaceId` | Ulid | да | `workspace_id TEXT` |
| `type` | `TEXT \| CHECKLIST` | да | `type TEXT` |
| `lifecycle` | `READY \| TOMBSTONED \| PURGING` | да | `lifecycle TEXT` |
| `noteGeneration` | integer ≥ 1 | да | `note_generation INTEGER` |
| `contentSchemaVersion` | integer ≥ 1 | да | в `raw_json` |
| `version` | integer ≥ 1 | да | `version INTEGER` |
| `createdBy`, `createdAt`, `updatedAt`, `deletedAt`, `schedule` | — | часть | `updated_at`, остальное в `raw_json` |

`title` в контракте отсутствует — заголовок производный (AD-26/AD-47): пока контент не скачан, строка показывает плейсхолдер.

## 8. Acceptance criteria эпика

- Холодный старт с 1000 заметок открывает список; числа в отчёте.
- Скролл 1000 строк без заметных пропусков кадров; методика и результат в отчёте.
- Одна команда гоняет tsc, oxlint, steiger и vitest — все зелёные.
- `grep` подтверждает: ни одного импорта `heroui-native` вне `shared/ui` и ни одного hex вне токенов (вывод показан).
- Итоговый отчёт: список стори со статусом, замеры, отклонения от spine с причиной, открытые вопросы.
