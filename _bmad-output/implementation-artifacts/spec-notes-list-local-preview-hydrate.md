---
title: 'Список заметок: локальный hydrate preview до первого paint'
type: 'bugfix'
created: '2026-11-19'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
baseline_commit: 'c1d32a7a624504a4769803c66d4ab548a99d3b03'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** На списке заметок после `listStatus=ready` сначала рисуются строки только с заголовком/плейсхолдером, а тело (`preview`) появляется позже через `useNoteContentPrefetch` — даже когда локальный снапшот уже есть. Пользователь видит «голые» карточки, которые потом вырастают.

**Approach:** До первого осмысленного paint строк первой страницы в режиме `list` синхронно по UX закрыть локальный hydrate preview из существующих снапшотов (те же правила, что `readDocumentPreview` / `304`). Пока hydrate первой страницы не завершён — скелетоны. Сеть и окно prefetch остаются через `useNoteContentPrefetch`; Option C (колонка `preview`) вне скоупа.

## Boundaries & Constraints

**Always:**
- AD-50: `pages`/`widgets` не импортируют `shared/lib`; hydrate — в `entities/note` (+ публичные API `shared/lib/content`), страница только компонует.
- Одно правило превью: то же, что `readDocumentPreview` / `readSnapshotPreview` в bootstrap (`304`).
- Gate только для режима `list`, когда экран уже готов показать note-rows; trash без preview-gate.
- Смена `workspaceId` / remount: карта previews очищается, hydrate перезапускается; stale previews не остаются.
- Локальный hydrate читает SQLite и не требует `AUTHENTICATED`; сетевой prefetch по-прежнему `enabled` только в `AUTHENTICATED`.
- Существующие `contentState` / notices (`missing` / `unavailable`) без нового «pop-in» после paint для уже-локального контента.

**Never:**
- Option C: persisted `preview` column / миграции схемы.
- Дублировать preview-правило в UI или pages.
- Гейтить trash на previews; ломать DEGRADED (локальный список без сети).
- Ждать сеть, чтобы снять скелетоны первой страницы.
- Крупные рефакторы prefetch/очереди вне seed + local hydrate.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Local snapshot есть | `list` ready, first-page ids со снапшотами | Скелетоны до конца локального hydrate; затем rows с preview без ожидания сети | Битый state → пустое preview, не падение |
| Снапшота нет | id без локального snapshot | После hydrate — paint + обычный `missing`/`unavailable` notice | Не выдумывать поздний preview |
| Workspace switch | смена `workspaceId` | `previews` clear + rehydrate; чужие preview не видны | In-flight старого WS отменяется/игнорируется |
| Trash | `mode=trash` | Prefetch off; без skeleton-gate по preview | N/A |
| DEGRADED | сессия без валидного access | Локальный hydrate идёт; сетевой prefetch выключен | Не ждать сеть вечно |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/bootstrap.ts` — private `readSnapshotPreview`; `loadNoteContent` `304` уже отдаёт `preview`. **Reuse** правило; **не** тащить write/network path в hydrate.
- `src/shared/lib/content/document/preview.ts` — `readDocumentPreview` (limit 160). Не менять семантику.
- `src/shared/lib/content/index.ts` — публичная дверь: добавить read-only API локального preview (single/batch) для entities.
- `src/entities/note/model/useNoteContentPrefetch.ts` — `previews` Map, clear on `workspaceId`, `onPreview`, `contentStateFor`/`snapshotPack`. Расширить: seed first-page ids + локальный hydrate → seed `previews` / флаг готовности first-page.
- `src/entities/note/model/contentPrefetch.ts` — сетевой loader/`onPreview`; оставить для сети; не подменять local hydrate сетевым `loadNoteContent`.
- `src/entities/note/ui/NoteListRow.tsx` + `noteRowFormat.ts` — body = `preview?.trim()`; notice если body пуст. Не менять контракт строки без нужды.
- `src/pages/notes-list/ui/NotesListPage.tsx` — `visibleIds` после viewability; `items` рисует note-rows сразу после `screen.kind=list`. **Compose:** передать first-page ids; держать skeletons пока entity не сигналит local hydrate ready.
- `src/pages/notes-list/model/screenState.ts` — `createSkeletonItems` / `NOTES_LIST_MIN_SKELETONS`. Reuse для gate.
- Тесты: `contentPrefetch.test.ts`, `noteRowFormat.test.ts`, `notesListState.test.ts`, `screenState.test.ts`, `notesListWorkspaceSwitch.test.ts` — расширить/добавить unit на hydrate + gate; не ломать packReady≠missing.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/*` (+ `index.ts`) -- публичный read-only API локального preview из снапшота (те же правила, что `readSnapshotPreview`) -- entities не лезут в private bootstrap
- [x] `src/entities/note/model/*` (+ export) -- hydrate first-page ids → seed `previews`; флаг/состояние «local hydrate ready»; clear на `workspaceId`; опционально seed ids в prefetch-окно вместе с `visibleIds`
- [x] `src/pages/notes-list/ui/NotesListPage.tsx` -- пока list готов, но local hydrate first-page не готов: скелетоны; не flash title-only; trash без gate
- [x] `src/entities/note/model/__tests__/*` (+ content tests) -- unit: gate ждёт hydrate; hydrated preview без сети; missing snapshot → notice path; workspace switch clears/rehydrates

**Acceptance Criteria:**
- Given первая страница `list` ready и у id есть локальный снапшот, when экран впервые показывает note-rows, then у этих строк уже есть preview (без ожидания сети) и до этого были только скелетоны (или эквивалентный loading), не title-only flash.
- Given id без локального снапшота, when hydrate first-page завершён, then строка показывает существующий missing/unavailable notice path, без нового pop-in preview «из ниоткуда».
- Given смена `workspaceId`, when список перестраивается, then previews предыдущей области не видны; hydrate новой области выполняется заново.
- Given `mode=trash`, when список корзины готов, then поведение preview-gate не ломает корзину (prefetch по-прежнему off).
- Given AD-50, when проверка границ, then `pages/notes-list` не импортирует `shared/lib` internals для hydrate.

## Implementation Notes

- `readLocalNotePreview` / `readLocalNotePreviews` в `shared/lib/content/snapshot/localPreview.ts`; bootstrap `304` зовёт тот же API (единое правило).
- Entity: `contentLocalHydrate.ts` + `useNoteContentPrefetch.hydrateTargets` / `localHydrateReady` (синхронно через `hydratedKey === hydrateKey`, без one-frame flash).
- Page: `shouldHoldNotesListForLocalHydrate` + `NOTES_LIST_MIN_SKELETONS`; seed `mergePrefetchSeedIds(firstPage, visible)`; trash → пустые targets / gate off; prefetch `enabled` только list+AUTHENTICATED.
- Тесты: `localPreview.test.ts`, `contentLocalHydrate.test.ts`, gate в `screenState.test.ts`, hydrate-ключ в `notesListWorkspaceSwitch.test.ts`.
- Verify 2026-11-19: `npm test` (entities note + content + notes-list) green; `npm run steiger` OK; `npm run typecheck` OK. Dirty unrelated: `Text.tsx`, apk — не трогались.
- Review fixes: first-page only (`buildFirstPageHydrateTargets` + `NOTES_PAGE_SIZE`); merge prefers non-empty; hydrate key sorted; per-target catch in batch; `resolveNotesListFlashItems` + pure ready/merge/clear helpers + tests.

## Spec Change Log

## Review Triage Log

- high — `NotesListPage` строит `hydrateTargets` из всех `[...drafts,...rows]`; после `loadMore` `hydrateKey` меняется → `localHydrateReady=false` → весь список снова скелетоны. Тот же рост раздувает prefetch seed. Проверено: `appendUniqueRows` наращивает `rows`. Route: patch.
- high — edge/claim: hydrate scope = full rows, не first-page (тот же дефект). Route: patch (group).
- medium — merge hydrate seed безусловно `set('', …)` и затирает network `onPreview` при rehydrate/`revision`. Проверено в `useNoteContentPrefetch` merge. Route: patch.
- medium — `joinHydrateTargetsKey` order-sensitive: reorder того же множества → ложный re-gate. Route: patch.
- medium — `readLocalNotePreviews`: throw mid-batch роняет весь seed через outer catch → пустая карта. Route: patch.
- medium — verification-gap: хук `localHydrateReady`/hydrate effect без executable coverage (только helpers). Disposition patch: pure ready/merge helpers + тесты.
- medium — verification-gap: page `items` hold не тестируется как композиция (только predicate). Disposition patch: pure builder items/hold + тест.
- medium — verification-gap: workspace-тест только сравнивает keys, не clear previews. Disposition patch: поправить assert/имя + покрыть clear через pure/controller helper.
- medium (unverified) — maybe-false: зависание openDatabase/read → скелетоны навсегда; нужен hang/timeout harness. Route: defer.
- low — sequential await в batch на ~50 id. Reject: повседневный вред мал, параллелизм — лишняя сложность.
- low — нет hook React-теста one-frame flash. Reject/covered by medium verification patch of pure ready formula.
- false — duplicate noteId+разные generation в одной пачке карты. Список не отдаёт один id дважды.
- false/reject — Code Map про `readSnapshotPreview` устарел: правка spec этого build запрещена triage.
- defer — bootstrap 304 `preview` не ассертится в `bootstrap.test.ts` (verification-gap disposition defer).
- defer — hang/timeout local hydrate (maybe-false high unverified).

## Design Notes

Chicken/egg: сейчас rows paint → viewability → `visibleIds` → prefetch → `onPreview`. Option B разрывает цикл: first-page ids из `useNotesList.rows` (+ drafts в list) идут в entity hydrate **до** paint rows.

Решения агента (пользователь не заметит форму API):
1. Новая дверь в `@/shared/lib/content` (не экспорт private `readSnapshot` / write path).
2. Gate в page через сигнал из `entities/note` (расширение prefetch-хука или тонкий соседний API) — страница не декодирует Yjs.
3. Seed `visibleIds ∪ firstPageIds` в сетевой prefetch после hydrate — улучшение, не блокер.
4. DEGRADED: скелетоны снимаются после локального hydrate, не после сети.

## Verification

**Commands:**
- `npm test -- src/entities/note/model/__tests__ src/shared/lib/content/__tests__ src/pages/notes-list` -- expected: зелёные тесты hydrate/gate + регрессии списка
- `npm run steiger` -- expected: AD-50 boundaries ок
- `npm run typecheck` -- expected: 0 ошибок по затронутым типам
