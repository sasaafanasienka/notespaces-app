---
story: E3H-S5
epic: E3H
title: "Страж компакции delete set и приёмка эпика"
status: done
baseline_commit: ee4204a
depends_on: [E3H-S1, E3H-S2, E3H-S3, E3H-S4]
ad: [AD-5, AD-34, AD-39, AD-42, AD-44, AD-45]
requirements: [FR9, FR10, NFR1, NFR4, NFR6, NFR7, NFR9, NFR10, AR1, AR9, AR11, AR12]
---

# E3H-S5 — Страж delete set и приёмка эпика

## Цель

Зафиксировать, что апдейт с delete set по-прежнему не схлопывается, и принять эпик целиком: одна
засеянная заметка на экране, замер простоя сокета, гейты, чистые границы, отчёт. Это не новая
продуктовая поверхность. Q8 и Q9 живут здесь, а не отдельными стори. Q10 и Q11 кодом не становятся.

Зависит от E3H-S1…S4: приёмка бессмысленна, пока сессия, строка, пределы и счётчики не влиты.

## User story

Как разработчик NoteSpaces, я хочу один страж, который падает, если delete set начнут выбрасывать, и
один прогон приёмки, который показывает тело заметки и записывает, сколько сокет живёт без ping, чтобы
эпик закрывался доказательствами, а не словами.

## Acceptance Criteria

**AC1**
**Given** критерий покрытия `isEmptyUpdate` / `isCoveredByDurableStateVector`: в `Y.diffUpdate` ноль
структур и ноль клиентов delete set (`src/shared/lib/content/compaction/durableStateVector.ts`),
**When** добавлен тест-страж,
**Then** апдейт, у которого `Y.diffUpdate` относительно durable state vector оставляет delete set,
не покрыт: `isCoveredByDurableStateVector` → `false`, строка tail не получает `acked`, снапшот не
меняется,
**And** код критерия не меняется: ни порога, ни «игнорировать удаления», ни клиентского rebase,
**And** запрос backend на отдельное подтверждение удалений не появляется ни новым файлом, ни правкой
`contracts/`. Промпт Q1 не пишется: триггер (сотни строк или сотни КиБ на реалистичной сессии) в этом
эпике не сработал.

**AC2**
**Given** скрипт `scripts/realtime-live-update.mts` и тот же кодек `src/protocol`,
**When** на staging засеивается одна заметка аккаунта
`notespaces.e2e.20261111215646@example.com`: абзац, заголовок раздела, жирный, курсив, подчёркивание,
зачёркивание,
**Then** на `emulator-5554` эта заметка показывает эти блоки, скриншот
`evidence/E3H-S5-seeded-note.png`,
**And** остальные заметки аккаунта и репозиторий backend не меняются,
**And** если скрипт не может записать `XmlFragment` тем же кодеком — стоп, фикстуру в приложение не
подкладывать (триггер Q8),
**And** скрипт не печатает тикет, токен и пароль.

**AC3**
**Given** один сокет к staging без ping,
**When** измерен простой до закрытия,
**Then** секунды и код закрытия записаны в `measurements.md` раздел `E3H.5`,
**And** `REALTIME_PING_INTERVAL_MS` меняется только если сервер закрыл соединение раньше 25 с; иначе
остаётся 25 000,
**And** число живёт в одном месте (`src/shared/config/realtime.ts`); тест, который ждёт 25 000,
обновляется только вместе с константой и только с этой причиной в отчёте,
**And** backoff не меняется: 250 и 30 000.

**AC4**
**Given** кадры `1013`, `1008`+`ACCESS_REVOKED`, `1008`+`NOTE_DELETED`,
**When** закрывается приёмка,
**Then** мобильный код под них не пишется и `contracts/` не меняется,
**And** если живые дампы уже лежат в evidence — они названы в отчёте,
**And** если дампов нет — доказательство названо явно: таблица фейкового сокета
(`src/shared/lib/realtime/__tests__/closeCodeTable.test.ts`),
**And** Q11 не реализуется: `src/protocol/` не переключается на пакет, промпт остаётся в `decisions.md`.

**AC5**
**Given** все стори E3H-S1…S4 влиты,
**When** собирается отчёт `_bmad-output/implementation-artifacts/epic-3-hardening-final-report.md`,
**Then** в нём есть: список стори и коммитов, чем проверен каждый AC PRD §4, числа `E3H.1`–`E3H.5`,
отклонения, открытые вопросы (Q3, Q10, Q11, Q13, Q16-хвост, замер 50/100 КиБ),
**And** email `notespaces.e2e.20261111215646@example.com` есть, пароля и тикета нет,
**And** § S3.1–S3.4 в `measurements.md` не переписаны.

**AC6**
**Given** гейты и границы,
**When** запускаю проверки от `ee4204a`,
**Then** `npm run ci` — код 0,
**And** `contracts/`, `ARCHITECTURE-SPINE.md` и набор зависимостей `package.json` без diff,
**And** в дереве нет NetInfo и других новых пакетов,
**And** `src/shared/api/transport.ts` без diff,
**And** purge при `ACCESS_REVOKED` не добавлен: локальные строки отзыва не стираются.

## Файлы/пути

- `src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts` — новый страж, критерий не менять
- `src/shared/lib/content/compaction/durableStateVector.ts` — только чтение, без правки правила
- `scripts/realtime-live-update.mts` — засев одной заметки тем же кодеком; тикет не печатать
- `src/shared/config/realtime.ts` — ping только по результату AC3
- `_bmad-output/implementation-artifacts/measurements.md` — раздел `E3H.5`; сводка ссылается на `E3H.1` и `E3H.4`
- `_bmad-output/implementation-artifacts/epic-3-hardening-final-report.md`
- `_bmad-output/implementation-artifacts/evidence/E3H-S5-seeded-note.png`

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/shared/lib/content/compaction
```

Засев и простой — на staging, HTTP через `System.Net.Http.HttpClient`, не через `curl.exe`. Устройство —
только `emulator-5554`. Скриншот — `cmd /c "adb exec-out screencap -p > …"`.

Границы:

```text
git diff ee4204a -- contracts _bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts
```

Ожидание: пусто по `contracts/`, spine и `transport.ts`. В `package.json` нет новых зависимостей.

## Вне объёма

Любой продуктовый код, который уже должен был войти в S1–S4: если его нет, стори приёмки его не
дописывает, а возвращает дыру в отчёт. Редактор, WebView, ввод, awareness-UI, outbox, `sync/push`,
`sync/pull`, change feed, purge по `invalidates`, серверная чистка Y.Doc, клиентский rebase, смена
backoff, переключение `src/protocol/` на пакет, кракозябры `transport.ts`, снятие пакетов шаблона,
NetInfo, замер тела 50/100 КиБ, правки `contracts/` и spine, новые коды закрытия.

## Ссылки на AD

- AD-5, AD-34 — компакция только когда diff пуст и по структурам, и по удалениям. State vector не
  доказывает, что сервер видел delete set.
- AD-39 — отчёт и скрипт без тикета, пароля и содержимого чужих заметок.
- AD-42 — кодек остаётся в `src/protocol/`, пока пакета нет.
- AD-44 — страж исполняется в CI, не «проверено глазами».
- AD-45 — приёмка на закреплённом staging и на том эмуляторе, который уже принят в Epic 3.

## Задачи (чеклист)

- [x] Тест-страж: delete set не покрывается и не переносится в снапшот. Критерий не изменён.
- [x] Одна заметка засеяна скриптом. Скриншот с абзацем, заголовком раздела и четырьмя пометками.
- [x] Простой сокета без ping записан. `25000` изменён только если закрытие раньше.
- [x] Backoff 250…30 000 не изменён. Q10 без нового кода. Q11 без переключения пакета.
- [x] `epic-3-hardening-final-report.md`: стори, коммиты, чем проверено, числа, отклонения, вопросы, email без пароля.
- [x] `npm run ci` = 0. Контракт, spine, `transport.ts`, зависимости без diff.
- [x] Коммит `feat(E3H-S5): …` делает разработчик стори. Нарезка коммит не делает.

## Отчёт по сборке

**Что изменено.** Три вещи, и только они, потому что остальное в этой стори — приёмка.

1. **Страж delete set.** Новый `src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts`
   (6 тестов). Сцена строится на настоящем Yjs: снапшот-основа, второй клиент вставляет абзац и
   **после** этого удаляет шесть символов уже известного серверу текста, поэтому апдейт удаления
   кодируется с нулём структур и одним клиентом delete set. Проверено: `Y.diffUpdate` оставляет
   delete set (структуры 0, клиенты 1), `isCoveredByDurableStateVector` → `false`, компакция →
   `DV_DOES_NOT_COVER` без `acked`, без записи снапшота и без удаления строк (`uncoveredUpdates = 1`,
   `deletedRows = 0`, `appliedSeq = 0`). Две контрольные пары не дают тесту доказывать не то: та же
   вставка без удаления тем же DV **покрыта**, а тот же tail без удаления **компактится**. Плюс
   статический страж критерия: в условии обязаны остаться оба слагаемых, опций «игнорировать
   удаления» и порога быть не должно. `durableStateVector.ts` в diff-е отсутствует.
2. **Скрипт.** `scripts/realtime-live-update.mts` получил два режима на том же кодеке
   `src/protocol` и тех же именах корней из `src/shared/lib/content/document/schema.ts`:
   `--body` дописывает тело схемы v1 (абзац, `heading level 2`, marks `bold`/`italic`/`underline`/
   `strike`) и отправляет его одним `SYNC`-апдейтом вместе с заголовком; `--idle` только открывает
   сокет, шлёт `sync-step-1` и молчит до закрытия (`--idle-max-ms`, по умолчанию 180 000). Второго
   набора констант кадров нет, тикет и пароль не печатаются.
3. **Документы.** `measurements.md` § `E3H.5`, `epic-3-hardening-final-report.md`,
   `evidence/E3H-S5-seeded-note.png`.

**Гейты.** `npx tsc --noEmit` — 0. `npx oxlint` — 0 (`Found 0 warnings and 0 errors`, 294 файла).
`npx steiger ./src` — 0 (`No problems found!`). `npx vitest run` — 0, `Test Files 100 passed (100)`,
`Tests 1140 passed (1140)`. `npm run ci` — 0. Точечно `npx vitest run src/shared/lib/content/compaction`
— 0. Прирост против S4 (`99` / `1134`): `+1` файл, `+6` тестов — ровно страж.

**Засев.** Одна заметка `01M76023N0PS90WDD974X8DS0A` (та же, что в § `E3H.1`), остальные 24 не
трогались: `GET /workspaces/{id}/notes` после засева — 25 заметок, все `READY`, `noteGeneration = 1`.
Тело: 0 → 3 блока, `UPDATE_BYTES = 691`, `STEP2_BYTES = 489`, `DV_AFTER_MS = 146`, `DV_BYTES = 123`.
На `emulator-5554` (release x86_64, тот же APK приёмки S4) открытая заметка показывает абзац
«Абзац приёмки: обычный текст.», заголовок раздела «Раздел приёмки», строку
`жирный · курсив · подчёркнутый · зачёркнутый` и бейдж «Подключено»; `uiautomator dump` подтверждает
узлы `note-title`, `note-body-block-0..2`, `note-connection-connected`. Скриншот:
`evidence/E3H-S5-seeded-note.png`.

**Простой сокета.** Один сокет на заметку, `sync-step-1` отправлен, `PING_SENT=0`. Прогон 1 —
**146,1 с** до закрытия, код **`1006`** (закрывающего кадра не было, `reason_len = 0`). Прогон 2
(контрольный) — закрытия **нет за 180,0 с**. Оба числа в `measurements.md` § `E3H.5`.

**Решение по ping.** `REALTIME_PING_INTERVAL_MS` остаётся **25 000**: единственное закрытие
случилось позже 25 с, а второй прогон не закрылся вовсе, значит условие «менять только если
закрытие раньше 25 с» не выполнено. Тесты, которые ждут `25000` (`boundaries.test.ts`,
`ping.test.ts`), не менялись; backoff `250…30 000` не менялся. Код `1006` — обрыв транспорта без
close-кадра, клиент уже трактует его как `NETWORK_CLOSED` и переподключается по backoff (пост-фикс
E3-S8).

**Отклонения.** (1) Ревью этого прохода — тремя линзами в самой сессии: подагентов на этой глубине
нет, поэтому `blind-hunter`, `edge-case-hunter` и `verification-gap` применены вручную к diff от
`baseline_commit`; триаж — в спеке. (2) Метка `BODY_MARKS=7` в выводе первого засева означала число
прогонов (4 marks + 3 разделителя); в скрипте она разделена на `BODY_RUNS` и `BODY_MARKS`,
повторный засев не делался, чтобы не дублировать блоки в единственной заметке. (3) Разделы
`E3H.2` и `E3H.3` в `measurements.md` не заводились: S2 и S3 не трогали устройство, их
доказательство — vitest; это названо в § 3 итогового отчёта. (4) Серверная проекция `notes.title`
у всех 25 заметок пуста (заголовок живёт в документе, AD-26/AD-47), поэтому засев подтверждается
контентом и экраном, а не метаданными списка.

**Границы.** `git diff 5e72daa -- contracts …ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts`
пуст; `git diff ee4204a -- …` тоже пуст. `src/protocol/` не переключён на пакет, новых кодов
закрытия нет, purge по `ACCESS_REVOKED` не добавлен, NetInfo и других зависимостей нет.

**Открытые вопросы.** Q3, Q10, Q11, Q13, хвост Q16 и замер тела 50/100 КиБ — перечислены в
итоговом отчёте эпика; внутри этой стори незакрытых вопросов нет.
