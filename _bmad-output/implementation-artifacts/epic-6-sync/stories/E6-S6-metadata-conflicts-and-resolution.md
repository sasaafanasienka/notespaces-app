---
story: E6-S6
epic: E6
title: "Конфликты metadata: PARKED, conflictJson и резолюция новой командой"
status: ready
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S3, E6-S4]
ad: [AD-8, AD-26, AD-31, AD-38, AD-41, AD-50]
requirements: [FR6, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR4, AR8, AR9, AR13]
---

# E6-S6 — Конфликты metadata: PARKED, conflictJson и резолюция новой командой

## Цель

Сделать конфликт metadata **видимым и разрешимым**, а не проглоченным. `CONFLICT` уже сохраняется в
`outbox.conflict_json` и паркует команду (S3); pull уже продолжает применяться к проекции (S4). Не хватает
третьей части AD-31: пользователь видит base/local/remote/currentVersion, резолюция создаёт **новую** команду
против `currentVersion`, `PARKED` становится `RESOLVED`, а `REJECTED` показывает «не сохранено» и
`problem.code`. Никакой last-write-wins, никакой автоматической резолюции и никакой правки payload
существующей команды.

Стори добавляет первый пользовательский экран синхронизации — лист конфликта — но проверяет его так, как это
принято в проекте: чистая модель + статический страж разметки, без рендерера (отклонение E3H § 8.2
наследуется).

## User story

Как пользователь, я хочу видеть, что моё изменение не сохранилось, потому что заметку изменили на другом
устройстве, и хочу решить это сам — повторить своё намерение поверх актуальной версии, — чтобы моё изменение
не потерялось молча и чужое не было затёрто.

## Acceptance Criteria

**AC1 — Конфликт сохранён точно и переживает рестарт.**
**Given** результат `CONFLICT` с `MetadataConflict`,
**When** он применяется,
**Then** `conflict_json` содержит ровно `entityId`, `currentVersion` и `fields[]`, каждый элемент —
`path`, `base`, `local`, `remote`; ни одно поле не переименовано и не «нормализовано»,
**And** state `PARKED`; после закрытия и повторного открытия базы конфликт читается тем же,
**And** `currentVersion` — целое ≥ 1 из ответа, а не вычисленное локально,
**And** локальная проекция не подменяет поля конфликта: `notes` хранит то, что пришло из pull, а не «local».

**AC2 — Pull не снимает парковку и не переписывает конфликт.**
**Given** `PARKED`-команда сущности E,
**When** pull приносит `NOTE_UPSERT` для E (в том числе с версией выше `currentVersion`),
**Then** `notes` обновляется по правилам S4 (`version`, `raw_json`, `title` не трогается),
**And** `PARKED` остаётся `PARKED`, `conflict_json` побайтово тот же; ни одна команда E не отправляется,
**And** повторный pull, `TOMBSTONE` или `RESTORE` для E не «лечат» конфликт сами,
**And** только резолюция (AC4) переводит `PARKED` в `RESOLVED`.

**AC3 — Ветка сущности заблокирована до резолюции.**
**Given** сущность E с `PARKED`,
**When** формируется батч (S2/S3),
**Then** ни одна команда E не попадает в батч — ни сама `PARKED`, ни более поздние `PENDING`,
**And** команды других сущностей отправляются нормально: парковка одной ветки не блокирует очередь,
**And** **Given** новая команда по E ставится в очередь, **Then** она принимается в outbox (намерение не
теряется), но не отправляется до резолюции; коалесценция `PENDING`/`attempts = 0` (S2) продолжает работать.

**AC4 — Резолюция: новая команда против `currentVersion`.**
**Given** `PARKED` с `conflict.currentVersion = C`,
**When** пользователь выбирает «повторить против текущей версии»,
**Then** в одной эксклюзивной транзакции: создаётся **новая** команда с новым `commandId` и новыми байтами,
`baseVersion`/`noteBaseVersion` = `C`, намерение совпадает с исходным (тот же тип и та же сущность),
`PARKED` → `RESOLVED`, прочие неотправленные команды E (если были) заменяются новой по правилу коалесценции
AD-29 (удаляются как заменённые, а не остаются с устаревшим `baseVersion`),
**And** `payload_json` ни одной существующей команды не изменён; резолюция — это новая строка, а не правка,
**And** новая команда `PENDING`, `attempts = 0`; её отправит следующая сессия (S7),
**And** повторный конфликт новой команды снова паркует её с новым `conflict_json`; история не теряется,
**And** **Given** `CREATE_NOTE` в конфликте (идентификатор уже существует), **Then** в E6 резолюция не
предлагается: команда остаётся `PARKED`, экран объясняет, что создать заметку с этим идентификатором нельзя;
это названное ограничение, а не молчаливый dead-end,
**And** отказ от намерения (удаление `PARKED`-команды без новой) в E6 не реализуется: AD-31 описывает
резолюцию как новую команду.

**AC5 — `REJECTED` — «не сохранено», без откатa контента.**
**Given** команда `REJECTED` с `problem.code`,
**When** экран читает состояние,
**Then** сущность помечена «не сохранено»; `problem.code` доступен без разбора `detail`; неизвестный код —
`Unsupported`,
**And** контент не откатывается: `yjs_updates`/`yjs_snapshot`/`notes` не меняются, редактор продолжает
показывать то, что набрал пользователь,
**And** зависимые команды той же сущности уже `REJECTED` (S3), и экран не показывает их как «в очереди»,
**And** кнопки повтора у терминального отказа нет; повтор — это новая команда пользователя, а не автоматика.

**AC6 — Экран конфликта: данные и правила без рендерера.**
**Given** `PARKED`-конфликт,
**When** строится модель листа,
**Then** модель содержит `entityId`, `currentVersion`, `fields[]` (path/base/local/remote) и доступные действия;
тексты — из словаря, а не из `detail`,
**And** разметка содержит `testID` `conflict-sheet`, `conflict-retry-current`, `conflict-close`; кнопка
резолюции доступна только когда резолюция возможна (AC4), иначе видна причина,
**And** закрытие листа (`conflict-close`) не меняет `PARKED`;
**And** ни в модели, ни в разметке нет автоматической резолюции, last-write-wins, «взять remote» или таймера,
который что-то решает за пользователя,
**And** статический страж проверяет разметку и отсутствие запрещённых слов/импортов (`shared/lib`,
`heroui-native` вне `shared/ui`), потому что рендерера в стеке нет.

**AC7 — «Не сохранено» в списке.**
**Given** заметка с `REJECTED`-командой,
**When** рисуется строка списка,
**Then** в модели строки есть состояние «не сохранено» с `problem.code`; строка не исчезает и не выдаёт себя за
сохранённую,
**And** заметка с `PARKED` показывает «конфликт» и открывает лист; заметка без проблем — ничего не показывает,
**And** решение принимает чистая функция `screenState`/`noteRowFormat`, а не JSX-ветвление по `problem`
(проверяется тестом).

**AC8 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** `pages` и `widgets` не импортируют `shared/lib`; `entities/note` отдаёт публичное состояние, а не
`outbox`-строки,
**And** в логах — `entityId`, `currentVersion`, `code`, число полей; ни `local`/`remote` значений, ни текста
заметки (AD-39).

## Файлы/пути

- `src/shared/lib/sync/conflicts.ts` — `readConflict`, `canResolve`, `resolveWithCurrentVersion`,
  `listConflictedEntities`.
- `src/shared/lib/sync/outbox/repository.ts` — `markResolved`, `replaceUnsentForEntity`, чтение `conflict_json`.
- `src/entities/note/model/useNoteSyncState.ts` — публичный снимок синхронизации для экрана (конфликт,
  «не сохранено», `code`), подписка через `useSyncExternalStore`.
- `src/entities/note/model/noteRowFormat.ts` — «не сохранено»/«конфликт» в строке.
- `src/widgets/conflict-sheet/index.ts`, `model/conflictSheet.ts`, `ui/ConflictSheet.tsx`.
- `src/pages/notes-list/model/screenState.ts` — флаги для листа и бейджа (без `shared/lib`).
- `src/pages/notes-list/ui/NotesListPage.tsx` — монтирование листа по публичному API `entities/note`.
- Тесты: `src/shared/lib/sync/__tests__/conflicts.test.ts`, `src/widgets/conflict-sheet/model/__tests__/conflictSheet.test.ts`,
  `src/test/__tests__/conflictSheetBoundary.test.ts`, `src/entities/note/model/__tests__/noteRowFormat.test.ts`,
  `src/pages/notes-list/model/__tests__/screenState.test.ts`.

**Где именно сегодняшнее поведение неполно (проверено по коду):**

- `src/shared/lib/sync/outbox/repository.ts` (S2) — есть `markParked` и `conflict_json`, но нет резолюции и
  `markResolved` с заменой неотправленных.
- `src/entities/note/model/useNotesList.ts` и `types.ts` — состояния синхронизации нет: строка знает только
  проекцию и контент.
- `src/pages/notes-list/ui/NotesListPage.tsx` — ни листа, ни бейджа.
- `src/widgets/` — единственный срез `editor-host`; `conflict-sheet` появляется впервые (AD-50: срез под
  первого реального потребителя).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/conflicts.test.ts
npx vitest run src/widgets/conflict-sheet
npx vitest run src/entities/note/model/__tests__/noteRowFormat.test.ts
npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts
npx vitest run
npm run ci
```

Запрещённая автоматика и импорты:

```text
Select-String -Path src\widgets\conflict-sheet\*.ts,src\widgets\conflict-sheet\**\*.ts -Pattern 'lastWriteWins|autoResolve|takeRemote|shared/lib|heroui-native'
```

Обязан ничего не найти.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Отказ от намерения (удаление `PARKED` без резолюции). Резолюция `CREATE_NOTE` со сменой идентификатора.
Резолюция расписаний/occurrence (нет команд). Автоматическая резолюция и LWW. Оркестратор (S7) — резолюция
только ставит команду в очередь. Экранные кнопки создания/удаления (S8). Новые состояния outbox. Новые
зависимости. Правки `contracts/`, spine, `transport.ts`, `package.json`. Логирование значений полей
конфликта.

## Ссылки на AD

- AD-8 — конфликты metadata явные: base/local/remote/currentVersion и новая команда.
- AD-31 — `CONFLICT` в `conflictJson`, `PARKED`, последующие команды не отправляются; pull не снимает
  парковку; резолюция — новая команда против `currentVersion`; `REJECTED` не откатывает контент.
- AD-29 — резолюция не правит payload, а создаёт новую команду; замена неотправленной допустима.
- AD-38 — `problem.code` без маппинга; неизвестное — `Unsupported`.
- AD-41 — серверно-производные данные читаются из SQLite через публичный API `entities/*`, а не из outbox в
  JSX; эфемерное состояние листа — React.
- AD-50 — `widgets/conflict-sheet` — новый срез под первого потребителя; `pages` не импортируют движки.

## Задачи (чеклист)

- [ ] `conflict_json` точен и переживает рестарт; `currentVersion` из ответа.
- [ ] Pull обновляет проекцию, но не снимает `PARKED` и не переписывает конфликт (тест).
- [ ] Батч не берёт ни `PARKED`, ни более поздние команды сущности; другие сущности идут.
- [ ] Резолюция: новая команда против `currentVersion`, `RESOLVED`, замена неотправленных, payload не правится.
- [ ] `CREATE_NOTE`-конфликт: резолюция не предлагается, ограничение названо.
- [ ] `REJECTED` — «не сохранено», `code`, без повтора, контент не откатывается.
- [ ] Модель листа и разметка `conflict-sheet`/`conflict-retry-current`/`conflict-close`; статический страж.
- [ ] Бейдж в строке списка через чистую функцию; тест `noteRowFormat`/`screenState`.
- [ ] Гейты 0; границы без diff; логи без значений полей. Коммит `feat(E6-S6): …` делает разработчик.

## Отчёт по сборке
