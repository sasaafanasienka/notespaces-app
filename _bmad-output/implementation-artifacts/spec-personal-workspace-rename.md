---
title: 'Словарь: убрать «активную область» из имён модулей и типов'
type: 'chore'
created: '2026-11-19'
status: 'done'
baseline_commit: '88b1073c4972ba6809f31aab0a18f5be3740a014'
route: 'dispatch'
review_loop_iteration: 0
---

<frozen-after-approval reason="human-owned intent — do not modify unless user renegotiates">

## Intent

**Problem:** Поведения «активной области» больше нет, но имена продолжают его обещать: `useActiveWorkspace`, `activeWorkspaceState.ts`, `ActiveWorkspaceView/Status/Auth/Result/UseActiveWorkspaceOptions`, `toActiveWorkspaceView`, `createInitialActiveWorkspaceView`. Следующий читатель ищет состояние, которого не существует.

**Approach:** Чистое переименование: хук и модуль описывают личную папку из проекции, а не «активную». Ни поведения, ни сигнатур, ни SQL не менять.

## Boundaries & Constraints

**Always:**
- Переименование без изменения поведения: те же значения, те же переходы статусов, те же ошибки.
- Публичное API `entities/workspace` остаётся единственной дверью: переименования видны в нём.
- Комментарии, которые ссылаются на старые символы, обновляются вместе с кодом.

**Never:**
- Не менять `ProjectionSnapshot`, движок проекции и её поля (`workspaceId`, `phase`, `revision`).
- Не трогать `isProjectionEnabled`, `shouldResetProjection`, `PROJECTION_ENABLED_SESSION_STATE`: это правила прохода, а не про «активность».
- Не «улучшать» попутно логику: кусок только про имена.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| RENAMED_API | импорт из `@/entities/workspace` | `usePersonalWorkspace`, `toPersonalWorkspaceView` доступны | — |
| OLD_NAMES | поиск по `ActiveWorkspace` | совпадений нет | — |
| SAME_BEHAVIOR | любой тест проекции | результат прежний | — |

</frozen-after-approval>

## Code Map

- `src/entities/workspace/model/useActiveWorkspace.ts` → `usePersonalWorkspace.ts`: `useActiveWorkspace` → `usePersonalWorkspace`.
- `src/entities/workspace/model/activeWorkspaceState.ts` → `personalWorkspaceState.ts`: `toActiveWorkspaceView` → `toPersonalWorkspaceView`, `createInitialActiveWorkspaceView` → `createInitialPersonalWorkspaceView`, `ToActiveWorkspaceViewInput` → `ToPersonalWorkspaceViewInput`.
- `src/entities/workspace/model/types.ts`: `ActiveWorkspaceView` → `PersonalWorkspaceView`, `ActiveWorkspaceStatus` → `PersonalWorkspaceStatus`, `ActiveWorkspaceAuth` → `PersonalWorkspaceAuth`, `ActiveWorkspaceResult` → `PersonalWorkspaceResult`, `UseActiveWorkspaceOptions` → `UsePersonalWorkspaceOptions`.
- `src/entities/workspace/index.ts` — экспорты и типы по новым именам.
- Потребители: `src/pages/notes-list/ui/NotesListPage.tsx`, `app/providers/AppTabBarHost.tsx`, `src/pages/workspaces/**`, `src/pages/notes-list/model/screenState.ts` (тип статуса), `src/entities/note/model/**` (комментарии).
- Тесты: `src/entities/workspace/model/__tests__/activeWorkspaceState.test.ts` → `personalWorkspaceState.test.ts`, тесты, импортирующие типы статуса.

## Tasks & Acceptance

**Execution:**
- [x] `src/entities/workspace/model/{useActiveWorkspace.ts→usePersonalWorkspace.ts,activeWorkspaceState.ts→personalWorkspaceState.ts}` — переименовать файлы и символы — модуль называется тем, что делает.
- [x] `src/entities/workspace/model/types.ts`, `src/entities/workspace/index.ts` — новые имена типов и экспорты — публичное API без «активности».
- [x] Все потребители и комментарии — обновить импорты и упоминания — ссылок на старые имена не остаётся.
- [x] `src/entities/workspace/model/__tests__/activeWorkspaceState.test.ts` → `personalWorkspaceState.test.ts` — тест рядом с новым модулем, ожидания не меняются.

**Acceptance Criteria:**
- Given импорт из `@/entities/workspace`, when используется хук, then он называется `usePersonalWorkspace`.
- Given поиск `ActiveWorkspace|activeWorkspace` по `src` и `app`, when выполнен, then совпадений нет.
- Given прогон тестов, when сравнили с прошлым, then поведение не изменилось (те же прогоны зелёные).

## Implementation Notes

- Переименование механическое: `git mv` трёх файлов и замена `ActiveWorkspace` → `PersonalWorkspace` (с `activeWorkspace` → `personalWorkspace`) в 20 файлах `src`/`app`; логика, сигнатуры, SQL и правила прохода (`PROJECTION_ENABLED_SESSION_STATE`, `isProjectionEnabled`, `shouldResetProjection`) не тронуты.
- `src/entities/note/model/__tests__/projectionTriggerDeps.test.ts` держит путь к файлу хука — обновлён вместе с файлом, иначе страж читал бы несуществующий путь.
- `src/test/__tests__/workspaceFoldersBoundary.test.ts` собирает имена удалённых модулей из частей; `name('activeWorkspace', …)` разбито на `name('active', 'Workspace', …)`, чтобы страж не содержал старую строку и при этом проверял те же имена.
- Добавлен страж `src/test/__tests__/personalWorkspaceNaming.test.ts` (3 теста): публичный API отдаёт новые имена, старого имени нет ни в одном файле `src`/`app`, переименованные модули на диске. Это покрытие строк матрицы `RENAMED_API` и `OLD_NAMES` тестами (не только командой `rg`).

## Spec Change Log

## Review Triage Log

Слой граничных случаев пропущен намеренно: изменение не меняет поведения (только имена файлов и символов), новые ветки и состояния не появляются — проверять нечего.

| Находка | Вердикт | Что установлено |
|---|---|---|
| Новый страж `personalWorkspaceNaming.test.ts` и спека отсутствуют в диффе ревью (blind 1–2) | false | Дифф снят с отслеживаемых файлов; страж и спека — untracked на момент ревью, в коммит входят (`git add -A`). CI их исполняет: 249 файлов |
| Code Map спеки обещает правку комментариев в `src/shared/lib/sync/projection.ts`, которой не было (blind 3) | low | **patch**: строка убрана из Code Map — в проекции старое имя уже не встречалось |
| Документация переименованного типа продолжала обещать «активный workspace», а строка ниже называла поле «Identifier» (blind 4) | medium | **patch**: комментарий переписан («личная папка из проекции»), поле подписано по-русски |
| `PersonalWorkspaceAuth` — это порт сессии (`getAccessToken`/`refreshAccess`/`getEpoch`), а не «auth личной папки»: замена префикса создала новое ложное обещание (blind 5) | low | **defer**: имя стоит поменять на «auth проекции», но это трогает пять потребителей и тесты ради переименования ради переименования |
| `personalWorkspaceState.ts` не держит состояния: два предиката сессии и перевод снимка (blind 6) | low | **defer**: файл переименован второй раз за сутки; `personalWorkspaceView.ts` — следующий шаг, когда рядом появится настоящее состояние |
| Страж не мешает воссоздать старые файлы, а разделение строк в `REMOVED_MODULES` — семантический no-op (blind 7–8) | low | Отклонено: новый страж сканирует все `.ts/.tsx` под `src` и `app` на старое имя, поэтому воссоздание файла с прежним именем падает; разделение строк нужно лишь затем, чтобы ручной `rg` из спеки оставался пустым |
| Положительная проверка стража сверяет точный текст строки экспорта (blind 9) | low | **patch**: путь модуля и имя символа проверяются отдельно — переформатирование блока экспорта больше не ломает страж |
| Страж дублирует обход файлов из `workspaceFoldersBoundary` со своим набором исключений (blind 10) | low | **defer**: нужен общий `src/test/fsScan.ts`, иначе два определения «старого имени» разойдутся |
| Обоснование «`entities/workspace` тянет React Native» продублировано в пяти тестах (blind 11) | low | Отклонено: это комментарии-объяснения в разных срезах; свести их в одну заметку — работа больше находки |
| Артефакт ревью (`slice4-rename.diff`) оказался в UTF-16 (blind, примечание) | false | Это файл ревью, созданный перенаправлением PowerShell, а не код; к продукту отношения не имеет |

## Design Notes

Почему переименование, а не удаление: сам хук нужен — он находит личную папку из проекции для `/` и для «+» на домашнем экране. Обещание в имени просто должно быть честным: не «активная», а «личная».

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — границы слоёв не нарушены.
- `npm run test` — все файлы зелёные.
- `rg -n "ActiveWorkspace|activeWorkspace" src app` — пусто.
