---
title: 'E3H-S2: честная строка списка и два отказа открытой заметки'
type: 'bugfix'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: eaf8c82d0a6289e652afcb150b138fe209345c6b
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening/stories/E3H-S2-honest-list-row-and-open-note-failures.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening-context.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-3-hardening/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `resolveNoteRowContentState` считает строку `missing` по пустому `notes.title` и `loaded` по непустому, хотя правда — есть ли `yjs_snapshot`. `noteSession.start` обрывает любой `unavailable`, включая `EVICTED`, до `GET`, даже в `AUTHENTICATED`.

**Approach:** Предикат строки: `unavailable` сильнее снимка, снимок — `loaded`, иначе `missing`. Наличие снимка читается локально пакетом по workspace. `EVICTED` при `AUTHENTICATED` и включённом `downloadContent` делает ровно один `GET`; иначе экран `unavailable` без кнопки. Терминальные причины по-прежнему до `GET`.

## Boundaries & Constraints

**Always:** AD-26, AD-47, AD-50, AD-54, AD-55. `isTerminalUnavailableReason` — единственный признак «не `EVICTED`»; список причин не копировать. «Можно скачать» = `sessionState === 'AUTHENTICATED'` и `downloadContent` задан. `pages/notes-list` не импортирует `shared/lib`. Ветвление в `noteSession` / `noteViewState`, не в зависимостях хука. Пустой title при снимке — `formatNotePlaceholder`. Экраны `note-view-error` и `note-view-unavailable` не сливать.

**Never:** NetInfo и любые новые зависимости. `contracts/`, spine, backend, backoff 250…30000, ping 25000. S3–S5, редактор, outbox, sync, purge, rebase. HTTP на строку. Логи тикетов, токенов, паролей, контента. Смена ключа сессии и пересоздание сокета при `DEGRADED → AUTHENTICATED`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Отметка | `unavailable` и снимок есть, title непуст | `unavailable`, пометка не `missing` | N/A |
| Снимок, пустой title | снимка нет отметки, title пуст или пробелы | `loaded`, notice `null`, заголовок — плейсхолдер | N/A |
| Нет снимка | отметки нет, title непуст | `missing`, `note-row-content-missing` | N/A |
| EVICTED онлайн | `AUTHENTICATED`, загрузчик есть | один `downloadContent`; успех → документ | терминальный ответ → `unavailable` без `note-view-retry`; сеть без снимка → `error` с повтором; второй GET только по кнопке |
| EVICTED офлайн | `DEGRADED` или загрузчик `undefined` | `unavailable`, `downloadContent` не вызван | кнопки нет |
| Терминал | `NOT_FOUND` и прочие терминальные, даже `AUTHENTICATED` | GET нет, `unavailable` без кнопки | N/A |
| Нет проекции | строки нет, терминальной отметки нет | `error` с повтором | не `unavailable` |
| Офлайн без снимка | нет `EVICTED` | остаётся `error` с повтором | не превращать в `unavailable` |

</frozen-after-approval>

## Code Map

- `src/entities/note/model/noteRowFormat.ts` — `resolveNoteRowContentState` (~266) сейчас смотрит `sessionTitle` / `projectedTitle`. Вход заменить на `{ unavailable, hasSnapshot }`. Порядок: отметка → снимок → `missing`. `formatNoteTitle` / `formatNotePlaceholder` не менять: пустой title уже даёт плейсхолдер.
- `src/entities/note/model/__tests__/noteRowFormat.test.ts` — ожидания «loaded из-за title» переписать. Непустой title без снимка = `missing`.
- `src/shared/lib/content/state.ts` — `resolveContentState` / `isTerminalUnavailableReason` переиспользовать. Добавить пакетное чтение ключей `(note_id, generation)` workspace без байтов `state` и без HTTP. `readNoteContentState` не ломать.
- `src/shared/lib/content/index.ts` — экспорт пакетного чтения. Репозиторий снапшота наружу не открывать.
- `src/entities/note/model/useNoteContentPrefetch.ts` — `contentStateFor` (~322) берёт факт снимка из пакета, не title. Пока чтение не вернулось, не ставить `missing` (иначе вспышка ложной пометки). `unavailable` и до чтения сильнее. `titles` по-прежнему только текст строки.
- `src/entities/note/model/noteSession.ts` — `start` (~530): `unavailable` + нетерминальная причина + `AUTHENTICATED` + `downloadContent` → тот же один `GET`, что у `missing`. Иначе ранний `unavailable`. Смена только `sessionState` того же ключа (~659) `start` не вызывает. `retry` на `unavailable` по-прежнему выходит.
- `src/entities/note/model/__tests__/noteSession.test.ts` — тест «EVICTED офлайн» сейчас активирует `AUTHENTICATED` и ждёт 0 GET (~336). Разделить: `AUTHENTICATED` → один GET; `DEGRADED` и `downloadContent: undefined` → 0 GET.
- `src/pages/note-view/model/noteViewState.ts` — `unavailable` сильнее документа. `error` несёт `canRetry`. `DEGRADED` + `EVICTED` не становится `error`. `shared/lib` не импортировать: страница уже знает причину из `@/entities/note`.
- `src/pages/note-view/model/__tests__/noteViewState.test.ts` — комбинации AC3–AC5 без рендерера.
- `src/pages/notes-list/ui/NotesListPage.tsx` — не трогать импорты. `contentState` уже приходит готовым.
- `src/entities/note/ui/NoteListRow.tsx` — `testID` пометки уже есть. Не трогать, если пометка не потерялась.
- Не менять: `contentPrefetch.ts`, backoff, ping, `useOpenNote` (загрузчик уже прокинут), S1 (`recoverPrincipal`, `signOut`).

## Tasks & Acceptance

**Execution:**
- [x] `src/entities/note/model/noteRowFormat.ts` -- предикат `unavailable` > снимок > `missing` -- AC1
- [x] `src/shared/lib/content/state.ts` -- пакет ключей снимка workspace -- AC2
- [x] `src/entities/note/model/useNoteContentPrefetch.ts` -- `contentStateFor` читает пакет, не title -- AC2
- [x] `src/entities/note/model/noteSession.ts` -- один GET только для `EVICTED` + `AUTHENTICATED` -- AC3–AC5
- [x] `src/pages/note-view/model/noteViewState.ts` -- два экрана, `EVICTED` в `DEGRADED` не `error` -- AC6
- [x] тесты предиката, сессии и экрана -- матрица; старый «loaded по title» назван в отчёте стори
- [x] гейты 0 -- AC7

**Acceptance Criteria:**
- Given снимок и пустой title без отметки, when строка решается, then нет `note-row-content-missing`, заголовок — плейсхолдер.
- Given `EVICTED` и `AUTHENTICATED`, when стартует `noteSession`, then `downloadContent` ровно один раз.
- Given `EVICTED` и `DEGRADED`, when заметка открывается, then GET нет и `canRetry` ложен.

## Implementation Notes

- Предикат: `unavailable`, затем `hasSnapshot`, иначе `missing`. `formatNoteTitle` и `formatNotePlaceholder` не менялись: пустой title по-прежнему плейсхолдер.
- Старые ожидания. `sessionTitle: ''` и непустой `projectedTitle` давали `loaded` без снимка. Пустой `projectedTitle` без сессионного заголовка давал `missing` из-за пустого title. Теперь пустой title при снимке — `loaded`, notice `null`, заголовок — плейсхолдер. Непустой title без снимка — `missing` (`note-row-content-missing`); тест назван `was "loaded" by title`. То же названо в отчёте стори.
- Пакет: `readWorkspaceSnapshotKeys`. SQL выбирает только `note_id, generation`, join на `notes.workspace_id`. `readSnapshotKeysByWorkspace` из `index.ts` не экспортируется. `readNoteContentState` не менялся.
- Хук: пока пакет `null` или id ещё не попал в чтение после записи заголовка, `missing` не ставится. `unavailable` сильнее и до чтения. `titles` остаётся текстом строки.
- `start`: нетерминальная отметка (`isTerminalUnavailableReason` ложен) + `AUTHENTICATED` + `downloadContent` идёт в тот же один `GET`, что `missing`. Иначе ранний `unavailable`. Смена только `sessionState` того же ключа `start` не вызывает.
- `missing` при `DEGRADED` по-прежнему зовёт загрузчик, если он задан. Отказ сети остаётся `error` с повтором, не `unavailable`.
- `resolveNoteView` уже держал порядок. Тесты фиксируют AC3–AC5. `shared/lib` страница не импортирует.
- Не тронуты: `contentPrefetch.ts`, `useOpenNote`, backoff, ping, `NotesListPage`, `NoteListRow`, `contracts/`, spine.
- Устройство не гонялось: стори доказывает предикат и один GET тестом.
- Пакет ключей хранится вместе с `workspaceId`: чужой пакет на первом кадре не ставит `missing`. Решение строки списка — `resolveNoteListContentState`.
- Гейты после патча ревью: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 1089, `npm run ci` 0.

## Spec Change Log

## Review Triage Log

- `false` — `contentStateFor` отдаёт `loaded`, пока пакет `null` или id в pending. Спека прямо запрещает ставить `missing`, пока чтение не вернулось. Это не дыра, а выбранный кадр без ложной пометки.
- `low`, reject — пустой `.catch` оставляет `null`, и строки без отметки остаются `loaded`. Список уже открыл ту же базу; следующий `availabilityEpoch` (окно prefetch) читает снова. Повтор и ветка ошибки — лишняя сложность для сбоя, которого в обычном проходе нет.
- `medium`, patch — смена `workspaceId`: `setSnapshotKeys(null)` стоит в эффекте, первый кадр режет строки по Set прошлого workspace и ставит `missing` строке со снимком. Пакет чужого workspace надо считать неготовым.
- `low`, reject — после GET открытой заметки список узнаёт о снимке на записи title (дебаунс 300 мс) или на следующем `availabilityEpoch`. Новая подписка на запись снимка шире прямой правки; холодный старт закрывает сам пакет.
- `low`, reject — `pendingSnapshotReads` ключуется `noteId`. Окно держится до следующего чтения; поколение за это время не меняется в обычном проходе. Ключ с generation — лишнее состояние.
- `false` — `DEGRADED → AUTHENTICATED` того же ключа не зовёт `start`. Так записано в Code Map и в тесте: сокет не пересоздаётся, уже открытый `unavailable` сам не скачивается.
- `false` — `missing` в `DEGRADED` по-прежнему зовёт загрузчик. AC5 требует оставить `error` с повтором, не `unavailable`. Это не второй закон для вытеснения.
- `low`, reject — пакет перечитывается на каждый `availabilityEpoch`. Это локальный SQL, не HTTP на строку. Окно «ещё не знаем» чуть длиннее, ложного `missing` нет.
- `medium`, patch — `contentStateFor` никто не вызывает. Предикат с литералом `hasSnapshot` не ловит возврат к title и потерю отметки. Решение строки списка вынести в чистую функцию и покрыть: отметка сильнее ключа, ключ этой generation → `loaded`, непустой title без ключа → `missing`, пакет не готов или pending → не `missing`, ключ другой generation → `missing`.
- `low`, reject — тест «нет колонки state» не ловит `SELECT *`. Текущий SQL колонки `state` не выбирает. Ужесточение стража не чинит поведение.
- `false` — пакет шире списка (старые generation, чужой lifecycle). `contentStateFor` сверяет `note.noteGeneration`. Лишняя пара не делает строку `loaded`.
- `low`, reject — комментарии `NotesListPage` / `NoteListRow` всё ещё говорят «loaded = заголовок». Пользователь их не видит, правка страницы не меняет поведение строки.
- reject — короткие AC спеки против матрицы. Починка — правка спеки этой сборки, её не делаем.
- `medium`, patch — edge: тот же первый кадр чужого workspace (`useNoteContentPrefetch`, пакет ещё от прошлого id).
- `low`, reject — edge: провал чтения после обнуления пакета. Тот же пустой `.catch`, повтор на следующем проходе окна.
- `low`, reject — edge: снимок записан раньше подписки на title. Тот же зазор до дебаунса.
- `false` — edge/claim: один GET не случается на смене только `sessionState`. Code Map это фиксирует.
- `medium`, patch — verification-gap: `contentStateFor` не покрыт; регрессия «loaded по title» и потеря `unavailable` при живом ключе останутся зелёными. Та же чистая функция.
- `medium`, patch — verification-gap: ветка `snapshotKeys === null` / pending не покрыта. Та же функция, отдельные входы «пакет не готов» и «удержание».
- `medium`, patch — verification-gap, прочее: первый кадр нового workspace. Тот же патч «чужой пакет неготов».

## Verification

**Commands:**
- `npx tsc --noEmit` -- expected: код 0
- `npx oxlint` -- expected: код 0
- `npx steiger ./src` -- expected: код 0
- `npx vitest run` -- expected: код 0
- `npm run ci` -- expected: код 0
