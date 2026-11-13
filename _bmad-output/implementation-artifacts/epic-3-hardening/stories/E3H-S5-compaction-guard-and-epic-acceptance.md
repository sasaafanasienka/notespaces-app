---
story: E3H-S5
epic: E3H
title: "Страж компакции delete set и приёмка эпика"
status: ready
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

- [ ] Тест-страж: delete set не покрывается и не переносится в снапшот. Критерий не изменён.
- [ ] Одна заметка засеяна скриптом. Скриншот с абзацем, заголовком раздела и четырьмя пометками.
- [ ] Простой сокета без ping записан. `25000` изменён только если закрытие раньше.
- [ ] Backoff 250…30 000 не изменён. Q10 без нового кода. Q11 без переключения пакета.
- [ ] `epic-3-hardening-final-report.md`: стори, коммиты, чем проверено, числа, отклонения, вопросы, email без пароля.
- [ ] `npm run ci` = 0. Контракт, spine, `transport.ts`, зависимости без diff.
- [ ] Коммит `feat(E3H-S5): …` делает разработчик стори. Нарезка коммит не делает.

## Отчёт по сборке

Заполняется после реализации. Итоговый отчёт эпика — отдельный файл, названный в AC5. В нарезке оба пусты.
