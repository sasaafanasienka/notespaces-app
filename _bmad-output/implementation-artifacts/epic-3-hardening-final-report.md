---
type: report
status: final
epic: E3H
title: "Epic 3-hardening — session, errors, diagnostics: итоговый отчёт приёмки"
project: notespaces-app
baseline: "ee4204a"
accepted: "2026-11-13"
gates: "tsc 0 / oxlint 0 / steiger 0 / vitest 100 файлов 1140 тестов / npm run ci 0"
---

# Epic 3-hardening — session, errors, diagnostics: итоговый отчёт приёмки

**Дата приёмки:** 2026-11-13. **Baseline нарезки эпика:** `ee4204a`. **Baseline приёмки:** `5e72daa`
(последняя стори, S4). **Коммит этого отчёта** — `feat(E3H-S5): …`, он же пятая стори эпика; свой
собственный хеш коммит содержать не может, поэтому S5 названа сообщением коммита, а S1–S4 — полными
хешами.

**Итог: эпик принят.** Одиннадцать AC PRD §4 закрыты либо живым доказательством на staging и
`emulator-5554`, либо тестом, который исполняется в `npm run ci`. Ни один пункт не закрыт словами
«проверено глазами». Два ограничения названы явно и не замаскированы: живых кадров `1013` и `1008` +
`ACCESS_REVOKED`/`NOTE_DELETED` нет (работа backend, Q10), а разметка экранов без рендерера
проверяется кодом и чистой функцией, а не рендером (отклонение 2).

Стенд: staging `https://notespaces-backend-staging.afanasienka.workers.dev/v1`, аккаунт
`notespaces.e2e.20261111215646@example.com` (пароль только в `.env.local`), устройство
`emulator-5554` (AVD `Pixel_9`, Android 17 / API 37, x86_64, release-сборка). Пароль, тикеты, токены
и текст чужих заметок в отчёт и в логи не попадают (AD-39).

## 1. Стори и коммиты

| Стори | Что закрыла | Коммит |
| --- | --- | --- |
| нарезка | 5 стори, FR1–FR10, инварианты, риски | `e673ff9bed2edf53a6104f1d379a37c6b21fe61b` |
| E3H-S1 | сессия после офлайн-старта, сокеты в `signOut` до wipe | `eaf8c82d0a6289e652afcb150b138fe209345c6b` |
| E3H-S2 | честная строка списка, `EVICTED` + `AUTHENTICATED` = один GET, два экрана отказа | `1ef6332f9291f9402f362ca78a96c31ab44f0eed` |
| E3H-S3 | причина предела 524 288 на экране, `send` не отдаёт 1 048 577 в сокет | `88f94130d6b70dfcc2186ec211c622a746c66ed7` |
| E3H-S4 | честный повтор `openAppDatabase`, счётчики хвоста на release | `5e72daae9d082ee32a482248c46eb977050782c9` |
| E3H-S5 | страж delete set, засев одной заметки, замер простоя, этот отчёт | `feat(E3H-S5): …` (коммит этой стори) |

Спеки: `spec-e3h-s1-session-offline-start-and-signout-sockets.md`, `spec-e3h-s2-honest-list-row-and-open-note-failures.md`,
`spec-e3h-s3-document-limit-and-frame-ceiling.md`, `spec-e3h-s4-database-retry-and-tail-counters.md`,
`spec-e3h-s5-compaction-guard-and-epic-acceptance.md`. Отчёты по сборке — в файлах стори
`epic-3-hardening/stories/E3H-S1…S5-*.md`.

## 2. Матрица «AC PRD §4 → результат → чем доказано»

| AC | Результат | Чем доказано |
| --- | --- | --- |
| 1. Офлайн-старт → сеть → `userId` и `connected`, процесс не убивали | подтверждён на устройстве: тот же процесс дошёл до «Подключено» (`sinceMountMs = 112437`) | `measurements.md` § `E3H.1`; [evidence/E3H-S1-offline-start-connected.png](evidence/E3H-S1-offline-start-connected.png); `src/shared/lib/session/__tests__/controller.test.ts` (повтор 5 000 мс, `AppState → active`, окно `requestId` 30 000), `src/entities/note/model/__tests__/noteSession.test.ts` (без `userId` сокета нет, повтор вызван) |
| 2. `signOut` при живом сокете: до wipe реестр пуст | подтверждён: реестр пуст — следствие самого `signOut`, а не отдельного вызова закрытия из теста | `src/shared/lib/session/__tests__/wipe.test.ts`, `controller.test.ts` (порядок `epoch + 1` → закрытие → wipe) |
| 3. Апдейт сверх 524 288: документ и база те же, причина на экране, повтора нет, заголовок и тело не спрятаны | подтверждён тестами: отказ `DOCUMENT_TOO_LARGE`, строка не пишется, текст причины внутри контента, вид не `unavailable` | `src/protocol/__tests__/limits.test.ts` (524 289 → отказ, документ не меняется), `noteSession.test.ts` (исход доходит до снимка экрана), `src/pages/note-view/model/__tests__/noteViewState.test.ts` (число 524 288 из `PROTOCOL_LIMITS`, `canRetry: false`, заголовок и тело на месте); разметка `note-view-document-too-large` внутри `note-view-content` — `NoteViewPage.tsx` (отклонение 2) |
| 4. `send` кадра 1 048 577 — отказ, сокет буфер не видит | подтверждён тестом: 1 048 577 → `false`, 0 кадров на проводе; 1 048 576 → `true`, 1 кадр; консоль молчит | `src/shared/lib/realtime/__tests__/socketFrameCeiling.test.ts` |
| 5. Снимок есть и `notes.title` пуст — нет `note-row-content-missing`; снимка нет — пометка есть; `unavailable` сильнее | подтверждён: порядок «отметка → снимок → `missing`», пустой title при снимке даёт плейсхолдер типа и даты | `src/entities/note/model/__tests__/noteRowFormat.test.ts`, `src/shared/lib/content/__tests__/workspaceSnapshotKeys.test.ts` (пакет ключей без BLOB и без HTTP) |
| 6. Вытеснение при живой сети — один `GET`; без сети `unavailable` без кнопки; офлайн без снимка — `error` с повтором | подтверждён: `EVICTED` + `AUTHENTICATED` → ровно один `GET`; `DEGRADED` → 0 `GET`; терминальные причины без кнопки | `src/entities/note/model/__tests__/noteSession.test.ts`, `src/pages/note-view/model/__tests__/noteViewState.test.ts` |
| 7. Отказ открытия базы не залипает: либо вторая попытка открывает, либо текст требует перезапуск | подтверждён: «забыть» сбрасывает только отвергнутый промис, живое соединение остаётся одно; для «схема новее» — вид `restart-required` без кнопки | `src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts`, `src/entities/note/model/__tests__/notesListRetry.test.ts`, `src/pages/notes-list/model/__tests__/screenState.test.ts` |
| 8. Release x86_64: число строк хвоста и сумма байт без содержимого | подтверждён на устройстве: **31** строка, **3594** байта, в подписи только «открытая заметка»; без флага маршрут уводит на главный экран | `measurements.md` § `E3H.4`; [evidence/E3H-S4-tail-counters.png](evidence/E3H-S4-tail-counters.png), [evidence/E3H-S4-dev-route-hidden.png](evidence/E3H-S4-dev-route-hidden.png); `src/shared/lib/content/tail/__tests__/tailCounters.test.ts`, `src/test/__tests__/devContentRoute.test.ts` |
| 9. Скриншот одной заметки с абзацем, заголовком раздела и пометками; замер простоя; `25000` изменён только если простой короче | подтверждён: абзац, `heading level 2` и четыре marks на экране; простой до закрытия **146,1 с** (код `1006`), второй прогон не закрылся за 180 с → **`25000` не менялся** | [evidence/E3H-S5-seeded-note.png](evidence/E3H-S5-seeded-note.png); `measurements.md` § `E3H.5` |
| 10. Delete set не компактится; backoff не изменён; `npm run ci` = 0; контракт, spine и зависимости без diff | подтверждён: апдейт из одного delete set не покрыт, компакция отказывает без `acked`/снапшота/удалений; backoff `250…30 000` тот же; гейты 0; `git diff` по границам пуст | `src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts` (6 тестов), `src/shared/lib/realtime/__tests__/boundaries.test.ts` (250 / 30 000 / 25 000), § 4 и § 5 этого отчёта |
| 11. Отчёт `epic-3-hardening-final-report.md` | этот файл | — |

## 3. Числа `E3H.1`–`E3H.5`

| Раздел | Есть? | Что измерено |
| --- | --- | --- |
| `E3H.1` | да | офлайн-старт → сеть без перезапуска: `connected` через `sinceMountMs = 112437`, `userId` уже был; скриншот |
| `E3H.2` | **нет** | S2 не трогала устройство: строка списка и два экрана отказа доказаны vitest (инвариант «доказательство — тест, не скриншот»); отдельного числа на устройстве у этой стори нет |
| `E3H.3` | **нет** | S3 по риску 5 нарезки доказывалась фейковым апдейтом в vitest: гнать 524 288 байт на общий staging запрещено. Числа стори — тестовые (524 289 отвергнут, 1 048 577 не ушёл), не замер на устройстве |
| `E3H.4` | да | хвост открытой заметки на release: **31** строка, **3594** байта (второй прогон — 29 строк), средний размер строки ≈ 116 байт |
| `E3H.5` | да | страж delete set: `uncoveredUpdates = 1`, `deletedRows = 0`, `appliedSeq = 0`; засев: 0 → 3 блока, `UPDATE_BYTES = 691`, `DV_AFTER_MS = 146`; простой: **146,1 с / `1006`** и «не закрылся за 180,0 с» |

Разделы `S1.3`–`S3.4` не переписывались; `E3H.1`, `E3H.4` и `E3H.5` — единственные добавленные.

## 4. Гейты (фактические)

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 294 файла, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run` | 0 | `Test Files 100 passed (100)`, `Tests 1140 passed (1140)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test` |
| `npx vitest run src/shared/lib/content/compaction` | 0 | компакция целиком, включая новый страж |

Прирост против S4 (`99` файлов / `1134` теста): `+1` файл, `+6` тестов — ровно страж delete set.

## 5. Границы и зависимости

```text
git diff 5e72daa -- contracts _bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts
git diff ee4204a -- contracts _bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts
```

Оба вывода пусты: `contracts/` (релиз 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts` —
без diff. В `package.json` новых зависимостей нет; NetInfo, `y-websocket`, `ws`, YAML-парсер и
TanStack Query не появлялись. `src/shared/lib/content/compaction/durableStateVector.ts` не менялся:
критерий покрытия, порог и «игнорировать удаления» остались прежними, второго набора констант
кадров нет, `src/protocol/` остаётся копией клиента (AD-42). Backoff `250…30 000` и ping `25 000`
не менялись. Миграций и новых таблиц нет.

## 6. Коды закрытия: что доказано живьём, а что таблицей

| Кадр | Живой дамп на staging | Доказательство |
| --- | --- | --- |
| `4001` (второй upgrade одним тикетом) | да — `evidence/E3-S8-close-codes.txt` | живой прогон |
| `1008` невалидный тикет, `1008` просроченный тикет | да — там же | живой прогон |
| `1013` (перегрузка актора) | **нет** | таблица фейкового сокета `src/shared/lib/realtime/__tests__/closeCodeTable.test.ts` |
| `1008` + `ACCESS_REVOKED` | **нет** | та же таблица |
| `1008` + `NOTE_DELETED` | **нет** | та же таблица |

Q10 не стал кодом: под `1013` и под `1008` с `ACCESS_REVOKED`/`NOTE_DELETED` мобильный код не
писался, новых кодов закрытия нет, `contracts/` без diff. Причина, почему живых дампов нет, — в
`decisions.md` (промпт backend; `1013` недостижим без нагрузки, `removeWorkspaceMember`/`deleteNote`
на аккаунте приёмки трогать нельзя). Q11 не реализован: `src/protocol/` на пакет
`notespaces-yjs-v1` не переключался, промпт остаётся в `decisions.md`.

## 7. Устройство и evidence

Устройство — только `emulator-5554`; второй AVD не поднимался. Release x86_64, пакет
`com.sasaafanasienka.notespacesapp`. Скриншоты этой стори и связанные с приёмкой:

- [evidence/E3H-S5-seeded-note.png](evidence/E3H-S5-seeded-note.png) — засеянная заметка: абзац,
  заголовок раздела, `жирный · курсив · подчёркнутый · зачёркнутый`, «Подключено»;
- [evidence/E3H-S4-tail-counters.png](evidence/E3H-S4-tail-counters.png) — счётчики хвоста;
- [evidence/E3H-S4-dev-route-hidden.png](evidence/E3H-S4-dev-route-hidden.png) — маршрут без флага;
- [evidence/E3H-S1-offline-start-connected.png](evidence/E3H-S1-offline-start-connected.png) —
  офлайн-старт → `connected`.

Засеяна ровно одна заметка аккаунта (`01M76023N0PS90WDD974X8DS0A`), остальные 24 не менялись:
`GET /workspaces/{id}/notes` после засева отдаёт 25 заметок, все `READY`, `noteGeneration = 1`.
Backend-репозиторий не открывался.

## 8. Отклонения

1. **Ревью шло без подагентов.** На этой глубине делегирование исчерпано, поэтому линзы
   (`blind-hunter`, `edge-case-hunter`, `verification-gap`) применены вручную к diff от
   `baseline_commit`; триаж — в спеке S5. Так же было в S3 и S4.
2. **Рендерера в закреплённом стеке нет.** Разметка `note-view-document-too-large`,
   `notes-list-restart-required` и включение маршрута `dev-content` проверяются кодом, чистыми
   функциями и статическими стражами, а не рендером. Разрывы записаны в `deferred-work.md`.
3. **Раздел `E3H.5` в `measurements.md` — единственный новый вместе с этой стори.** `E3H.2` и
   `E3H.3` не заводились: S2 и S3 не трогали устройство (см. § 3), и выдумывать им «замер» было бы
   хуже, чем назвать отсутствие.
4. **Замер простоя неповторяемый по времени закрытия.** Первый прогон закрылся на 146,1 с кодом
   `1006` (закрывающего кадра не было), второй не закрылся за 180 с. Оба числа записаны; решение по
   ping принято по правилу «только если закрытие раньше 25 с» — оно не сработало.
5. **Серверная проекция `notes.title` у всех 25 заметок пуста.** Заголовок живёт в документе и в
   клиентской колонке (AD-26, AD-47), поэтому засев подтверждается контентом и экраном, а не
   метаданными списка.
6. **`BODY_MARKS=7` в выводе первого засева** — это число прогонов (4 marks + 3 разделителя), а не
   число marks. Метка исправлена в скрипте (`BODY_RUNS` и `BODY_MARKS`), повторный засев не делался,
   чтобы не дублировать блоки в единственной заметке; marks проверены экраном и `uiautomator`.

## 9. Открытые вопросы

| Вопрос | Состояние |
| --- | --- |
| **Q3** — purge по `ACCESS_REVOKED` | не сделан: сокет закрывается, локальные строки остаются. Полное стирание — первый кусок эпика синхронизации, по `invalidates` |
| **Q10** — живые `1013` / `1008` + `ACCESS_REVOKED` / `1008` + `NOTE_DELETED` | работа backend; промпт в `decisions.md`; на клиенте доказательство — таблица `closeCodeTable.test.ts` |
| **Q11** — пакет `notespaces-yjs-v1` | пакета нет; `src/protocol/` не переключён, промпт в `decisions.md` |
| **Q13** — потолок backoff | `250…30 000` остаётся; другой потолок — только следующим релизом контракта |
| **Q16, хвост** — кракозябры `src/shared/api/transport.ts` и пакеты шаблона Expo | не тронуты: отдельная уборка перед следующим нативным релизом |
| **Замер тела 50/100 КиБ** | ворота перед редактором, не стори этого эпика: `encodeStateAsUpdate` на теле 50 и 100 КиБ (замена абзацев, удаление половины, вставка обратно). Около 400 КиБ — стоп и выбор серверной чистки или rebase |
| **Q-4 spine** — владелец пакета protocol | переоткрывается при старте web/PWA или при опубликованной версии пакета |

## 10. Секреты и контент

Email приёмочного аккаунта — `notespaces.e2e.20261111215646@example.com` — в отчёте есть. Пароля,
тикетов, токенов и тела чужих заметок в отчёте, скриншотах и логах нет: скрипт печатает длины,
коды и времена; сервисный экран — два числа; `uiautomator dump` содержит только текст нашего
собственного сида. Тикет в URL сокета не логировался, `beforeSend`/`beforeBreadcrumb` не менялись.

## 11. Что сознательно не вошло

Редактор, WebView, ввод, курсоры, awareness-UI; outbox, `sync/push`, `sync/pull`, change feed,
создание и удаление заметок, корзина; purge по `invalidates` (Q3); серверная чистка `Y.Doc` и
клиентский rebase (Q2); замер тела 50/100 КиБ; смена потолка backoff (Q13); переключение
`src/protocol/` на пакет (Q11); уборка `transport.ts` и пакетов шаблона (Q16, вторая половина);
новые зависимости, включая NetInfo; правки `contracts/`, spine и backend-репозитория; пуш и релиз в
стор.
