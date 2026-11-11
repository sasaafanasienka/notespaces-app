---
story: E2-S4
epic: 2
title: "Контент и заголовок — канонический base64, Y.Doc, ETag/304, generation/schema guard, title с дебаунсом 300 мс"
status: drafted
baseline_commit: 8659389
depends_on: [E2-S1, E2-S3]
ad: [AD-3, AD-4, AD-26, AD-27, AD-35, AD-38, AD-43, AD-47, AD-54]
requirements: [R5, R9, R14, NFR1, NFR3, NFR4]
---

# E2-S4 — Контент и заголовок: codec, `Y.Doc`, ETag/304, generation/schema, `title` 300 мс

## Цель

Клиент скачивает bootstrap-контент заметки по `GET /notes/{id}/content`, проверяет `noteGeneration` и `schemaVersion`, применяет полный Yjs-`update` к `Y.Doc`, сохраняет снапшот с ETag в `yjs_snapshot` и пишет `title` из `Y.Text` с дебаунсом 300 мс единственным писателем.

## User story

Как пользователь, я хочу видеть настоящий заголовок заметки в списке, чтобы отличать заметки по тексту, а не по дате и типу.

## Acceptance Criteria

**AC1**
**Given** base64 из контракта,
**When** кодек декодирует и кодирует,
**Then** он реализует строгий RFC 4648 §4 (padded): алфавит `A–Z a–z 0–9 + /`, длина кратна 4, `=` только в конце и в правильном количестве (2 или 3 байта → `==`/`=`),
**And** отвергаются: отсутствующий паддинг, пробелы и переводы строк, base64url-символы (`-`, `_`), длина вида 4n+1, ненулевые хвостовые биты (`AB==`); на каждое правило — отдельный тест с ожидаемой ошибкой,
**And** `encode(decode(x)) === x` для всех фикстурных значений, а на случайных байтах результат совпадает с `lib0/buffer.toBase64` (lib0 0.2.120 — оракул каноничности, не источник истины).

**AC2**
**Given** секция `noteContentBootstrap` пинового `contracts/fixtures.yaml`,
**When** прогоняю тесты кодека,
**Then** `updateBase64`/`stateVectorBase64` пустых TEXT- и CHECKLIST-документов декодируются в те же байты, что hex-векторы `yjsSchema`, а `stateVectorBase64` равен base64 от `01 01 02` (`AQEC`),
**And** все четыре ETag-вектора совпадают с пересчитанными независимо, а `conditional`-матрица (matching/weak/wildcard/stale/generation change/404/409/unparseable) закреплена как таблица ожидаемых статусов (её прогоняет тест на фейковом транспорте).

**AC3**
**Given** сохранённый ETag в `yjs_snapshot`,
**When** клиент запрашивает контент,
**Then** уходит `If-None-Match` с сохранённым значением (strong-форма);
`304` → тело не читается, контент не применяется, обновляется только `last_used_at`;
`200` → применяется полный `update` и сохраняется новый ETag,
**And** `404`/`409` терминальны и типизированы (контент помечается недоступным, снапшот не пишется); `429`/`503` уходят в retry E2-S1; ответ больше `CONTENT_MAX_BASE64_CHARS` (699052) отвергается типизированной ошибкой до декодирования.

**AC4**
**Given** ответ `NoteContent`,
**When** клиент применяет контент,
**Then** создаётся пустой `Y.Doc`, применяется `update` (`Y.applyUpdate`, yjs 13.6.33), затем проверяются `meta.schemaVersion === 1`, `meta.noteType === notes.type`, `noteGeneration === notes.note_generation`,
**And** любое несовпадение — отказ от применения без «исправления» (AD-35/AD-43) с типизированной причиной `SCHEMA_UNSUPPORTED` / `TYPE_MISMATCH` / `GENERATION_MISMATCH`: снапшот не пишется, `title` не меняется, строка остаётся «контент не загружен»; на каждый случай — тест на мутированной фикстуре,
**And** документ, не проходящий схему v1 (нет `meta`/`title`/`body`|`items`), не персистится (AD-43).

**AC5**
**Given** успешное применение,
**When** сохраняется снапшот,
**Then** в `yjs_snapshot` пишется `(note_id, generation, state = Y.encodeStateAsUpdate(doc), applied_seq = 0, etag, last_used_at = now_ms)` через upsert на `(note_id, generation)`,
**And** чтение снапшота и применение `state` к пустому документу даёт тот же `title` и те же корни (`meta`/`title`/`body`|`items`); `length(state) > 0`; `state` — BLOB (не base64); `applied_seq = 0`, потому что tail-апдейтов в этом эпике нет.

**AC6**
**Given** применённый контент,
**When** проходит 300 мс,
**Then** `title` пересчитывается из `doc.getText('title')`, нормализуется (trim; пустая строка → `NULL`) и пишется отдельной эксклюзивной транзакцией,
**And** два применения в пределах 300 мс дают одну запись; повторное применение того же контента идемпотентно (значение не «мигает»); падение в окне дебаунса исправляется при следующей загрузке документа (тест: снапшот есть, `title` пуст → после загрузки документа заголовок восстановлен),
**And** `UPDATE notes SET title` встречается только в `shared/lib/content/**` (grep-AC).

**AC7**
**Given** экран списка,
**When** ему нужно состояние контента строки,
**Then** `entities/note` отдаёт `contentState: 'loaded' | 'missing' | 'unavailable'` для текущей generation, определяемое по наличию строки `yjs_snapshot` (без сети в хуке),
**And** `missing` («ещё не скачано») и `unavailable` (после `404`/`409`/вытеснения) различимы, потому что UX-DR2 требует разных подписей.

**AC8**
**Given** staging,
**When** выполняю ручную проверку контента (`System.Net.Http.HttpClient`, `TryAddWithoutValidation` для `If-None-Match`),
**Then** `200` с `ETag` из 50 символов (`"ncb1.<43 base64url>"`), повтор с strong-формой → `304` и пустое тело, с `W/"…"` → `304`, с устаревшим ETag → `200`, с `*` → `304`, неизвестный `noteId` → `404`,
**And** в отчёте стори зафиксировано: `curl.exe` в этой среде теряет кавычки в `If-None-Match`, сервер игнорирует валидатор и отвечает `200` — это ложный вывод, а не дефект сервера.

**AC9**
**Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`,
**Then** код 0; `yjs` 13.6.33 и `lib0` 0.2.120 добавлены точными пинами; таблица `yjs_updates` не создаётся.

## Файлы/пути

- `src/shared/lib/content/codec/base64.ts`, `.../codec/index.ts`, тесты `.../codec/__tests__/base64.test.ts`, `.../codec/__tests__/fixtures.test.ts`
- `src/shared/lib/content/document/schema.ts` (проверка `meta`/корней), `.../document/apply.ts` (`Y.Doc` + `applyUpdate` + guard), `.../document/title.ts` (извлечение и нормализация)
- `src/shared/lib/content/title/titleWriter.ts` (дебаунс 300 мс, собственная транзакция)
- `src/shared/lib/content/snapshot/snapshotRepository.ts`, `.../snapshot/types.ts`
- `src/shared/lib/content/bootstrap.ts` (GET content + ETag + `304`), `.../index.ts`
- `src/entities/note/model/useNoteContent.ts`, `src/entities/note/index.ts`
- тесты: `.../document/__tests__/apply.test.ts`, `.../title/__tests__/titleWriter.test.ts`, `.../snapshot/__tests__/snapshotRepository.test.ts`
- `package.json` (`yjs` 13.6.33, `lib0` 0.2.120 — точные пины)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

```powershell
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'UPDATE notes SET title'   # только shared/lib/content/**
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'yjs_updates'               # пусто
npx vitest run src/shared/lib/content
```

Staging-probe (AC8): `GET /v1/notes/{id}/content` c `If-None-Match` в strong-, weak- и устаревшей форме; плюс `noteId` из засеянного аккаунта (`.env.local`).

## Вне объёма

Очередь и лимиты prefetch (E2-S5), бюджет и вытеснение (E2-S6), отображение пометок и состояний экрана (E2-S7), редактор и WebView, `yjs_updates`, tail-апдейты, компакция по durable state vector, checklist-поведение, изменение контента (запись), миграция схемы документа.

## Ссылки на AD

- AD-3, AD-4 — контент сходится через Yjs; схема v1: `meta` + `title` + один корень.
- AD-26 — `title` — производная, один писатель, дебаунс 300 мс, идемпотентно.
- AD-27 — владелец контента — нативный `Y.Doc`, не WebView.
- AD-35 — generation: несовпадение не применяется, «исправлений» нет.
- AD-38 — типизированные ошибки, `Unsupported` для неизвестного кода.
- AD-43 — схема проверяется на границе, документ вне схемы не персистится.
- AD-47 — заголовок существует только после скачанного контента.
- AD-54 — bootstrap-GET, ETag `ncb1` в `yjs_snapshot.etag`, `304` без тела и без применения.

## Задачи (чеклист)

- [ ] `base64.ts` + тесты каноничности (7 негативных правил) + сверка с `lib0/buffer`.
- [ ] Тесты на `noteContentBootstrap`: два пустых документа, `AQEC`, четыре ETag-вектора, `conditional`-матрица.
- [ ] `bootstrap.ts`: `If-None-Match`, `304` без применения, лимит base64, терминальные `404`/`409`.
- [ ] `apply.ts`: `Y.Doc` + `applyUpdate`, guard `schemaVersion`/`noteType`/`noteGeneration`, три типа отказа.
- [ ] `snapshotRepository`: upsert снапшота с ETag и `last_used_at`, чтение и `touch`.
- [ ] `titleWriter`: дебаунс 300 мс, отдельная транзакция, идемпотентность, восстановление после падения.
- [ ] `entities/note`: `useNoteContent` + `contentState` в публичном API.
- [ ] Staging-probe AC8; отчёт стори (включая замечание про `curl.exe`) и коммит `feat(E2-S4): …`.
