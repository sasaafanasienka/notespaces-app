---
story: E2-S4
epic: 2
title: "Контент и заголовок — канонический base64, Y.Doc, ETag/304, generation/schema guard, title с дебаунсом 300 мс"
status: done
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

- [x] `base64.ts` + тесты каноничности (7 негативных правил) + сверка с `lib0/buffer`.
- [x] Тесты на `noteContentBootstrap`: два пустых документа, `AQEC`, четыре ETag-вектора, `conditional`-матрица.
- [x] `bootstrap.ts`: `If-None-Match`, `304` без применения, лимит base64, терминальные `404`/`409`.
- [x] `apply.ts`: `Y.Doc` + `applyUpdate`, guard `schemaVersion`/`noteType`/`noteGeneration`, три типа отказа.
- [x] `snapshotRepository`: upsert снапшота с ETag и `last_used_at`, чтение и `touch`.
- [x] `titleWriter`: дебаунс 300 мс, отдельная транзакция, идемпотентность, восстановление после падения.
- [x] `entities/note`: `useNoteContent` + `contentState` в публичном API.
- [x] Staging-probe AC8; отчёт стори (включая замечание про `curl.exe`) и коммит `feat(E2-S4): …`.

## Отчёт по сборке (2026-11-12)

Baseline: `8659389` — значение из front matter сохранено как есть. HEAD на старте сборки:
`5b4baed` (`feat(E2-S3): …`); стори собрана поверх него, дерево на старте было чистым.
`.env.local` читался только для staging-пробы; в коммит не входит, пароль не печатался ни в
логах, ни здесь. Зависимости: добавлены **только** `yjs` 13.6.33 и `lib0` 0.2.120 точными
пинами (транзитивно приехал `isomorphic.js` 0.2.5 — зависимость самого `yjs`).

### Задачи

- [x] **AC1** — `src/shared/lib/content/codec/base64.ts`: свой строгий кодек RFC 4648 §4
  (padded). Декодер отвергает по одному правилу на код ошибки: `INVALID_ALPHABET`
  (пробел, `\n`, `\t`, `-`, `_`), `MISSING_PADDING` (`AQE`, `AQ`), `INVALID_LENGTH` (`4n+1`),
  `INVALID_PADDING` (`=` в середине, `A===`, `====`, `AQE==`), `TRAILING_BITS` (`AB==`).
  `encode(decode(x)) === x` на всех фикстурных значениях; на случайных байтах длины 0…96
  энкодер побайтово совпадает с `lib0/buffer.toBase64` (lib0 — оракул, не источник истины).
  Тестов: 14 (`codec/__tests__/base64.test.ts`).
- [x] **AC2** — `codec/__tests__/fixtures.test.ts` (9 тестов) на пиновых фикстурах из
  `src/shared/api/__tests__/contractFixtures.ts` (транскрипция, а не вторая копия):
  `updateBase64`/`stateVectorBase64` пустых TEXT и CHECKLIST декодируются в те же байты, что
  hex-векторы `yjsSchema`; `stateVectorBase64 === 'AQEC'` и равен
  `encodeBase64(01 01 02)` = `Y.encodeStateVector` применённого пустого документа; после
  применения материализуются документированные корни (`meta`/`title`/`body`|`items`); все
  четыре ETag-вектора пересчитаны **независимо** (`sha256(domain‖0x00‖noteId‖0x00‖
  decimal(gen)‖0x00‖stateVectorBytes)` → base64url без паддинга → 50 символов) и совпали;
  `conditional`-матрица (8 строк) прогнана на `FakeTransport` через настоящий
  `shared/api`-клиент: 304/304/304/200/200/404/409/200 → `not-modified`×3, `content`×2,
  `unavailable` 404/409, `content`.
- [x] **AC3** — `src/shared/lib/content/bootstrap.ts`: `fetchNoteContent` кладёт сохранённый
  ETag в `If-None-Match` (strong-форма, проверено тестом на заголовке запроса);
  `loadNoteContent` на `304` вызывает только `touchSnapshot` (байты `state` и `etag` не
  меняются, `last_used_at` обновляется) и ничего не применяет; `200` пишет новый ETag;
  `404`/`409` → типизированный `{kind:'unavailable', reason, code}` + отметка недоступности,
  снапшот не пишется; `429`/`503` не типизируются как «недоступно» — уходят как `ApiError`
  с `retryable: true` после трёх попыток клиента (E2-S1), состояние остаётся `missing`;
  ответ длиннее `CONTENT_MAX_BASE64_CHARS` (699052) отвергается `ContentError
  ('CONTENT_TOO_LARGE')` **до** декодирования, плюс независимая проверка
  `CONTENT_MAX_NOTE_BYTES` по байтам. 13 тестов (`__tests__/bootstrap.test.ts`).
- [x] **AC4** — `document/apply.ts`: создаётся пустой `Y.Doc`, применяется `Y.applyUpdate`
  (yjs 13.6.33), затем guard'ы: форма схемы → `meta.schemaVersion` **и** конверт
  `schemaVersion` → `meta.noteType` vs `notes.type` → конверт `noteGeneration` vs
  `notes.note_generation`. Отказ — без «исправления»: документ уничтожается, снапшот не
  пишется, `title` не меняется, причина типизирована (`DOCUMENT_SCHEMA_INVALID`,
  `SCHEMA_UNSUPPORTED`, `TYPE_MISMATCH`, `GENERATION_MISMATCH`). 17 тестов
  (`document/__tests__/apply.test.ts`), каждый отказ — на **мутированной** фикстуре;
  документ вне схемы (нет `meta`, `schemaVersion` не число, посторонний корень, лишний
  корень контента, нечитаемые байты) не персистится (AD-43).
- [x] **AC5** — `snapshot/snapshotRepository.ts`: upsert `(note_id, generation)` с
  `state = Y.encodeStateAsUpdate(doc)` (BLOB, `typeof(state) = 'blob'` — проверено тестом),
  `applied_seq = 0`, `etag`, `last_used_at`; `readSnapshot`/`readSnapshotMeta` (метаданные
  без байтов), `touchSnapshot`. Строки разных generation сосуществуют (AD-35). Обратное
  чтение: `state` → пустой `Y.Doc` даёт тот же `title` и те же корни, `length(state) > 0`.
  7 тестов (`snapshot/__tests__/snapshotRepository.test.ts`).
- [x] **AC6** — `title/titleWriter.ts`: синглтон процесса, дебаунс `TITLE_DEBOUNCE_MS` (300)
  из конфига, запись **отдельной эксклюзивной транзакцией**, SQL
  `UPDATE notes SET title = ? WHERE id = ? AND title IS NOT ?` — идемпотентность одной
  инструкцией (повтор с тем же значением не меняет строку: проверено `total_changes()`).
  Два применения в окне → одна запись (spy), `dispose` отменяет отложенную, нормализация
  `trim`, пустая строка → `NULL`; восстановление после падения в окне дебаунса: снапшот
  есть, `title` пуст → следующая загрузка документа возвращает заголовок. 7 тестов
  (`title/__tests__/titleWriter.test.ts`). Grep: `UPDATE notes SET title` — только
  `src/shared/lib/content/title/titleWriter.ts:44`.
- [x] **AC7** — `shared/lib/content/state.ts`: `loaded`/`missing`/`unavailable` для текущей
  generation; `missing` определяется наличием строки `yjs_snapshot` (чтение без сети),
  `unavailable` — терминальный `404`/`409`/guard или вытеснение, отметка живёт в реестре
  процесса с ключом `(noteId, generation)` (колонку статуса вводить нельзя: миграция v2
  закреплена, инвариант 6 эпика). `entities/note`: `useNoteContent` + чистое ядро
  `noteContentState.ts` (9 тестов) и `contentState` в публичном API; `refresh` сети не
  касается — тест с загрузчиком, который бросил бы, если бы его позвали.
- [x] **AC8** — staging-проба ниже: матрица 5/5, `ETag` ровно 50 символов, тело `304`
  пустое, `404` на неизвестный `noteId`, и зафиксирован артефакт `curl.exe`.
- [x] **AC9** — гейты 0 (см. ниже), `yjs`/`lib0` — точные пины, `yjs_updates` — 0
  совпадений в `src`.
- [x] **Сверх чеклиста, по требованию AC9** — `metro.config.js` + `runtime/webcrypto.ts`:
  без подмены `lib0/webcrypto` release-сборка **падала** (см. «Решения», п. 9).

### Проверено (коды возврата)

```text
npx tsc --noEmit                                   -> 0
npx oxlint                                         -> 0   (0 warnings, 0 errors, 150 файлов, 97 правил)
npx steiger ./src                                  -> 0   (No problems found!)
npx vitest run                                     -> 0   (36 файлов, 424 теста)
npm run ci                                         -> 0
npx expo export --platform android                 -> 0   (android bundle: 5.9 MB .hbc)
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 -> 0 (BUILD SUCCESSFUL in 1m 55s)
adb install -r android\app\build\outputs\apk\release\app-release.apk -> 0 (Success)
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity -> 0 (Status: ok, COLD, 2829 ms)
```

Grep-AC:

```text
UPDATE notes SET title            -> только src/shared/lib/content/title/titleWriter.ts:44
yjs_updates                       -> 0 совпадений в src
package.json: "yjs": "13.6.33"    -> да (точный пин, без ^ и ~)
package.json: "lib0": "0.2.120"   -> да (точный пин, без ^ и ~)
shared/lib в src/pages            -> 0
fetch( в src/entities             -> 0
```

Устройство (не блокирует AC): release x86_64 пересобран после появления `yjs` в бандле,
установлен и запущен на `emulator-5554` — приложение стартует, список читается из SQLite
(«Всего: 25», 25 строк), `FATAL EXCEPTION` в crash-буфере нет:
[первый кадр release-сборки](../../evidence/E2-S4-release-start.png). Эмулятор в этот
прогон остался в `DEGRADED` (баннер «Нет сети…») даже после включения сети: staging с
эмулятора недоступен (`ping 8.8.8.8` с устройства проходит, Wi-Fi помечен «без интернета»),
это среда, а не регрессия S4 — контентный слой в UI ещё не вызывается (пометки — E2-S7).
Путь заголовков на устройстве будет проверяться в S5/S7, когда появится prefetch.

### Staging-проба AC8

Метод: только `System.Net.Http.HttpClient` + `TryAddWithoutValidation` (кавычки в
`If-None-Match` сохраняются). Аккаунт приёмочный, `notespaces.e2e.20261111215646@example.com`
(пароль не печатался), `GET /v1/auth/login` → `200`, найден один `PERSONAL`/`READY`
workspace, в первой странице 10 заметок, контент есть у первой.

| Случай | Ожидание | Статус | `ETag` | Тело |
| --- | --- | --- | --- | --- |
| обычный `GET` | 200 | **200** | 50 символов | 237 байт |
| strong `If-None-Match` (verbatim `ETag`) | 304 | **304** | 50 | 0 |
| weak `W/"…"` | 304 | **304** | 50 | 0 |
| устаревший валидатор | 200 | **200** | 50 (новый) | 237 |
| `*` | 304 | **304** | 50 | 0 |
| неизвестный `noteId` | 404 | **404** | — | 164 (`application/problem+json`) |

Тело `200`: `schemaVersion = 1`, `noteGeneration = 1`, `noteId` совпадает с запрошенным,
`update` — 112 символов base64, `stateVector` непустой. Форма ETag:
`"ncb1.<43 base64url>"` = 50 символов.

**`curl.exe` в этой среде теряет кавычки.** Тот же самый запрос через `curl.exe` с тем же
валидатором дал `200`, а с заведомо неверным — тоже `200`: валидатор до сервера доезжает
испорченным, сервер его игнорирует и отвечает `200`. Это ложный вывод «304 не работает», а
не дефект сервера — поэтому пробы `304` в этой стори (и в E2-S8) делаются только
`HttpClient` с `TryAddWithoutValidation`.

### Решения

1. **Свой кодек base64, а не `lib0`.** `lib0/buffer` принимает `base64url` и потерянный
   паддинг, то есть декодирует то, что контракт не разрешает. Контракт требует строгий RFC
   4648 §4, поэтому декодер свой, а `lib0` остаётся оракулом каноничности в тестах.
2. **Схема v1 проверяется набором корней, а не `instanceof`.** В формате обновления Yjs имя
   корня передаётся, а класс — нет: после `Y.applyUpdate` корень всегда generic
   `AbstractType` (проверено: `meta.constructor.name === 'AbstractType'`, `instanceof Y.Map
   === false`), а после `doc.getMap` — всегда `Y.Map`. Пустые корни вообще не кодируются,
   поэтому документ с пустым `items` в TEXT неотличим от документа без него. Отсюда
   проверки: набор корней (`meta`, `title`, ровно один корень контента, посторонних нет),
   наличие `meta`, типы значений в `meta`, совпадение корня с `noteType`. Ограничение
   зафиксировано тестом «пустой лишний корень не виден» — это свойство формата, а не дыра в
   guard'е: персистить документ с непустым чужим корнем нельзя, и это проверено.
3. **Порядок guard'ов — как в AC4: применить, потом проверить.** Проверка «по конверту»
   доверяла бы конверту больше, чем документу; сервер мог бы прислать `noteGeneration = N`
   с документом generation `N-1`, и клиент применил бы чужие правки (AD-35).
4. **`304` — только `last_used_at`.** Байты не читаются и не перезаписываются: `304` не
   несёт тела, а перезапись `state` была бы работой, которая участвует в учёте объёма
   (AD-55) и в блокировках писателя, ничего не меняя.
5. **Терминальность по статусу, а не по коду проблемы.** `404`/`409` → `unavailable`
   (`NOT_FOUND`/`CONFLICT`), а код проблемы сохраняется для диагностики (неизвестный код —
   `UNSUPPORTED`, AD-38). `429`/`503`/сеть не становятся «недоступностью»: их уже повторил
   клиент, и заметка не должна навсегда пометиться недоступной из-за временного отказа.
6. **Состояние контента — реестр в памяти + наличие строки.** Колонку статуса ввести
   нельзя (миграция v2 закреплена, состав `yjs_snapshot` фиксирован AD-55), поэтому
   терминальный отказ живёт как состояние процесса с ключом `(noteId, generation)`.
   `missing` определяется наличием строки, `unavailable` — отметкой; они различимы, как
   требует UX-DR2. Цена — потеря отметки при перезапуске (открытый вопрос).
7. **Идемпотентность заголовка — в SQL.** `title IS NOT ?` сравнивает и с `NULL`, поэтому
   одна инструкция закрывает «`NULL` → текст», «текст → `NULL`» и «тот же текст → ничего»,
   без чтения-изменения-записи и без второго владельца значения. Проверено через
   `total_changes()`.
8. **Писатель заголовка — синглтон процесса.** Дебаунс должен склеивать применения из
   разных мест (открытие заметки в S7, prefetch окна в S5), иначе «два применения в 300 мс
   → одна запись» выполнялось бы только внутри одного вызова.
9. **Metro-шим `lib0/webcrypto` — вынужденное и точечное решение.** `yjs` тянет
   `lib0/random` → `lib0/webcrypto`, а React-Native-сборка `lib0` требует
   `isomorphic-webcrypto`, которого нет в закреплённом стеке и который добавлять нельзя.
   Без подмены Metro падал на `import "isomorphic-webcrypto/src/react-native"` и release
   не собирался вовсе. Подменён **один** модуль (`lib0/webcrypto` → `runtime/webcrypto.ts`),
   а не выключены exports и не заменён весь `lib0`. Шим использует
   `globalThis.crypto.getRandomValues`, если runtime его даёт, иначе — `Math.random`
   (принятый риск: `yjs` нужна уникальность `clientID`, не CSPRNG; AD-43 запрещает
   `clientID = 1`, а не требует криптостойкости). Риск записан здесь и в шапке шима.
10. **`useNoteContent` принимает готовый HTTP-клиент.** На списке из 25 строк клиент на
    строку — это 25 клиентов; экран (S7) сможет передать один. По умолчанию клиент
    создаётся из сессии, переданной страницей (AD-50, без импорта `entities/session`).
11. **Внутренние модули контента не выходят в публичный API.** Наружу — `loadNoteContent`,
    `readNoteContentState`, `resetContentAvailability`, `setTitleWriter` и типы. Кодек,
    схема, репозиторий снапшота и писатель заголовка остаются внутренними: иначе у
    контента появился бы второй способ обойти guard'ы generation/schema.
12. **Тесты — на настоящем SQLite (`openTestDatabase`) и `FakeTransport`.** Дебаунс
    проверяется фейковыми таймерами, но запись — реальным SQL: идемпотентность `IS NOT` и
    BLOB-колонку на заглушке не проверить. Сеть запрещена глобально (`src/test/setup.ts`).
13. **Комментарии про таблицу tail-апдейтов переписаны без литерала.** Grep-AC стори
    требует пустой результат по `yjs_updates`; сама таблица не создаётся (миграция v2 не
    менялась), а упоминание в прозе дало бы ложное совпадение.

### Отклонения

1. **`metro.config.js` изменён** (не входит в «Файлы/пути» стори): добавлен
   `resolver.resolveRequest` для одного модуля `lib0/webcrypto`. Без этого release-сборка
   падает — проверено фактически (`createBundleReleaseJsAndAssets FAILED`), поэтому
   альтернативы «не трогать конфиг» не было.
2. **`src/shared/lib/content/runtime/webcrypto.ts`** — новый шим (и его тест
   `runtime/__tests__/webcrypto.test.ts`, 5 тестов). Появился как следствие п. 1.
3. **`src/shared/lib/content/state.ts`** — новый модуль сверх списка: в нём живёт AC7
   (`loaded`/`missing`/`unavailable`) и реестр недоступности; без него AC7 негде держать.
4. **`src/shared/lib/content/__tests__/bootstrap.test.ts`** — тест сверх списка: в нём
   AC3-матрица на `FakeTransport` и склейка «GET → guard'ы → снапшот → заголовок».
   Списочные тесты (`codec`, `apply`, `snapshotRepository`, `titleWriter`) на месте.
5. **`src/shared/lib/content/document/index.ts`** и **`.../codec/index.ts`** — внутренние
   barrel'ы модулей (в списке были только `codec/index.ts` и файлы `document/*`).
6. **`src/entities/note/model/noteContentState.ts` + тест** — чистое ядро сверх
   `useNoteContent`: рендерера в стеке нет, поэтому AC7 проверяется без React (как
   `notesListState.ts` в E1-S5).
7. **`shared/lib/content` импортирует `shared/lib/storage` через публичный API**
   (`../storage`), а не через `db/driver`: `SqlDriver`/`openAppDatabase` уже экспортированы
   срезом хранилища, и обходить его API незачем.
8. **`entities/note/index.ts` расширен** (`useNoteContent`, `EMPTY_NOTE_CONTENT_VIEW`,
   типы `NoteContent*`): публичный API среза — единственная дверь к контенту для страницы.
   `types.ts` не менялся, поэтому тест «точный список runtime-экспортов» остался зелёным.
9. **`useNoteContent` не подключён к экрану.** Пометки и состояния контента — E2-S7,
   prefetch — E2-S5. В `pages` ничего не менялось; проверка на устройстве ограничена
   стартом приложения и чтением списка.
10. **`package-lock.json` изменился** вместе с `package.json` (две новые зависимости плюс
    транзитивный `isomorphic.js`); в коммит входят оба файла.

### Открытые вопросы

- **Отметка недоступности не переживает перезапуск.** После рестарта заметка с `404`
  снова читается как `missing`, и prefetch (E2-S5) один раз попробует сеть. Колонка статуса
  потребовала бы миграции, а миграция v2 закреплена в E2-S1 и инвариант 6 эпика запрещает
  расширять контентные таблицы «на будущее». Решение осознанное; если в S6/S7 понадобится
  устойчивость — это отдельная миграция и отдельное решение.
- **Реестр не очищается при logout автоматически.** `resetContentAvailability` экспортирован
  для wipe (`shared/lib/session/wipe.ts`), но вызов туда не добавлен: это файл S2 и вне
  объёма S4. Утечка ограничена: ключ содержит `noteId` (ULID), поэтому чужой пользователь
  не увидит чужую метку; в S6/S7 вызов стоит добавить.
- **`410 GONE` не терминализирован.** Матрица отказов контента его не содержит (только
  404/409), поэтому `410` сейчас уходит вызывающему как `ApiError`. Если сервер начнёт
  отдавать `410` для заметок в purge — решение принимать в E2-S8.
- **Параллельные `loadNoteContent` одной заметки не дедуплицируются.** Два одновременных
  вызова дадут два запроса и два upsert'а (последний выигрывает); запись заголовка склеится
  дебаунсом. Очередь и окно prefetch с дедупликацией — E2-S5.
- **Документ после применения не уничтожается.** Он нужен писателю заголовка на 300 мс,
  дальше ссылок на него нет (GC). Когда появится редактор (AD-27), владение документом
  нужно будет передавать явно, а не «через синглтон писателя».
- **Корень `title`, закодированный как `Y.Map`, неотличим от пустого `Y.Text`** (см.
  «Решения», п. 2): такой документ даст пустой заголовок, а не отказ. Документ с **данными**
  в посторонних корнях отвергается.
- **Pre-existing дефект кодировки:** `src/shared/api/transport.ts` содержит mojibake в
  комментариях (пришёл из более раннего коммита). Файл не входит в объём S4 и не менялся;
  стоит починить отдельным `chore`-коммитом.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя линзами (blind hunter, edge cases,
verification gaps): субагенты на этой глубине делегирования недоступны. Проверялось по
диффу от `5b4baed` и по фактическим прогонам (гейты, bundle, staging-проба, release на
эмуляторе).

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | blind | `yjs` не бандлится в React Native: `lib0/webcrypto` требует `isomorphic-webcrypto`, которого нет и нельзя добавлять — release-сборка падала на `createBundleReleaseJsAndAssets` | high | patch: точечный Metro-resolver на `lib0/webcrypto` + собственный шим; проверено `expo export` (5.9 MB bundle) и `assembleRelease` (BUILD SUCCESSFUL) |
| 2 | blind | Проверка схемы через `instanceof Y.Map` не работала бы: после `applyUpdate` корни — generic `AbstractType`, пустые корни вообще не кодируются | high | patch: проверка набором корней и типами значений в `meta` + тест, фиксирующий свойство формата |
| 3 | edge | `title` мог бы стираться/мигать при повторной загрузке | high | patch: `AND title IS NOT ?` + тест через `total_changes()`; повторное применение не меняет строку |
| 4 | edge | `429`/`503` могли бы навсегда пометить контент недоступным | high | patch: терминальность только по 404/409; тест «3×503 → `ApiError.retryable`, состояние остаётся `missing`» |
| 5 | verification | Ответ сверх лимита отвергался бы после декодирования (бесполезная работа и риск OOM) | high | patch: `CONTENT_MAX_BASE64_CHARS` до декодирования + байтовый лимит после; тест на 699053 символа |
| 6 | edge | `304` мог бы перезаписать `state` (лишняя работа, участие в бюджете) | high | patch: только `touchSnapshot`; тест сравнивает байты до/после и `last_used_at` |
| 7 | edge | Документ generation N+1 мог бы примениться к строке generation N | high | patch: guard по конверту **и** по документу + тест на мутированном конверте (AD-35) |
| 8 | verification | Заголовок мог бы записаться не отдельной транзакцией | medium | patch: `withExclusiveTransaction` в `writeNoteTitle` + тест с обёрнутым драйвером (ровно 1 транзакция) |
| 9 | edge | Два применения в окне дебаунса давали бы два `UPDATE` | medium | patch: дебаунс-синглтон процесса + тест «одна запись, последнее значение» |
| 10 | verification | Тест `If-None-Match` сначала читал заголовок в нижнем регистре и падал бы ложно | medium | patch: `'If-None-Match'` как у `client.test.ts`; поймано прогоном |
| 11 | edge | Клиент на каждую строку списка (25 HTTP-клиентов) | medium | patch: `useNoteContent` принимает готовый `client` (S7 передаст один) |
| 12 | verification | Падение в окне дебаунса не проверялось | medium | patch: тест «снапшот есть, `title` пуст → после загрузки документа заголовок восстановлен» |
| 13 | edge | `globalThis.crypto` в Node/Hermes — getter-only; подмена в тестах шима падала | low | patch: `vi.stubGlobal` + `unstubAllGlobals` (найдено прогоном) |
| 14 | blind | В комментариях упоминалась таблица tail-апдейтов — это дало бы ложное совпадение grep-AC | medium | patch: формулировка без литерала; grep пуст |
| 15 | edge | Отметка недоступности не переживает перезапуск и не чистится logout'ом | low | открытый вопрос (нужна миграция/вызов в wipe — вне объёма S4) |
