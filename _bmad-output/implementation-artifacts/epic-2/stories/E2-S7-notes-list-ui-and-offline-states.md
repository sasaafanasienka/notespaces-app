---
story: E2-S7
epic: 2
title: "Экран списка — реальная проекция, заголовки по мере prefetch, пометка «контент не загружен», состояния и sign-out"
status: done
baseline_commit: 8659389
depends_on: [E2-S3, E2-S5, E2-S6]
ad: [AD-24, AD-26, AD-41, AD-47, AD-50, AD-51, AD-52, AD-53, AD-54, AD-55]
requirements: [R2, R5, R8, NFR1, NFR2, NFR5, UX-DR2, UX-DR3]
---

# E2-S7 — Экран списка: реальные заметки, заголовки, пометка и офлайн

## Цель

Экран показывает реальные заметки личного workspace с настоящими заголовками по мере prefetch, честно различает «ещё не скачано» и «контента нет, нужна сеть», переживает офлайн и состояние `DEGRADED`, уводит на вход при `REJECTED` и даёт явный sign-out.

## User story

Как пользователь, я хочу видеть свои заметки с заголовками, понимать, где контента нет, и выходить из аккаунта осознанно, чтобы список был правдой, а не догадкой.

## Acceptance Criteria

**AC1**
**Given** сессия `AUTHENTICATED` и активный workspace,
**When** экран открывается,
**Then** он читает проекцию из `entities/workspace`/`entities/note`, показывает 20–25 реальных заметок, `count` совпадает с числом строк, дублей нет, скролл доходит до последней строки,
**And** экран не делает ни одного сетевого вызова: `Select-String` по `fetch(` в `src/pages` и `src/entities` даёт 0.

**AC2**
**Given** состояние контента строки (`loaded` | `missing` | `unavailable`),
**When** строка рендерится,
**Then** при `loaded` показывается `title`; при `missing` — детерминированный плейсхолдер «тип и дата» (AD-47) и подпись «контент не загружен»; при `unavailable` — подпись «контент не загружен, нужна сеть»,
**And** подписи различимы по `testID` (`note-row-content-missing` / `note-row-content-unavailable`), а пустая строка вместо заголовка не появляется ни при каких данных (`null`, `''`, `'   '`),
**And** форматирование вынесено в чистое ядро `noteRowFormat.ts` и покрыто тестами (без рендера).

**AC3**
**Given** состояния экрана,
**When** они меняются,
**Then** `loading` — не менее 8 скелетонов; `empty` — текст пустого workspace (не ошибка); `error` — сообщение и кнопка повтора; `DEGRADED` — баннер «нет связи, доступно только прочитанное» без ухода на вход; `REJECTED` — переход на экран входа, а не пустой список с ошибкой,
**And** отображение «состояние сессии + состояние списка → экран» реализовано чистой функцией `model/screenState.ts` и покрыто тестом на все комбинации.

**AC4**
**Given** шапка списка,
**When** пользователь нажимает sign-out,
**Then** показывается подтверждение; после подтверждения выполняется logout из E2-S2 (best-effort `POST /auth/logout`, wipe, `LOGGED_OUT`) и открывается экран входа; отмена не меняет ничего,
**And** кнопка доступна только в `AUTHENTICATED`/`DEGRADED`; в `REJECTED` экран уже на входе.

**AC5**
**Given** прокрутка списка,
**When** меняется видимое окно,
**Then** экран передаёт видимые id в `entities/note` (`useNoteContentPrefetch`), окно сдвигается вслед за скроллом, при уходе с экрана prefetch отменяется,
**And** `pages` не импортируют `shared/lib` (Steiger), стили и цвета — только через `shared/ui` и семантические токены (AD-52/AD-53).

**AC6**
**Given** staging и release-сборка x86_64,
**When** выполняю сценарий на эмуляторе,
**Then** по шагам: чистая установка → вход тестовым аккаунтом → список 20–25 заметок → плейсхолдеры сменяются заголовками по мере prefetch → `am force-stop` + `am start -W` → заголовки на месте без сети → авиарежим → список и заголовки читаются, приложение не разлогинивается → выход из авиарежима → сессия возвращается в `AUTHENTICATED`, проекция обновляется,
**And** шаги, точные команды `adb` и наблюдаемый результат записаны в отчёт стори.

**AC7**
**Given** доказательства,
**When** снимаю артефакты,
**Then** в `_bmad-output/implementation-artifacts/evidence/` появляются `E2-S7-light.png`, `E2-S7-dark.png` (реальные заголовки) и `E2-S7-content-missing.png` (строка с пометкой), а `adb shell uiautomator dump` подтверждает `testID` пометки,
**And** скриншоты сняты через `cmd /c "adb exec-out screencap -p > …"` (PowerShell портит PNG).

**AC8**
**Given** производительность,
**When** замеряю холодный старт с 25 реальными заметками по методике `measurements.md` (n ≥ 5, первый запуск отброшен),
**Then** медиана ≤ 2000 мс и не больше чем в 2 раза хуже числа Epic 1 (654 мс на аппаратном GPU), результат записан в `measurements.md` (раздел S2.7),
**And** скролл 25 строк на аппаратном GPU даёт ≤ 1 % кадров > 33 мс; превышение записывается как риск с числом, а не «приемлемо».

**AC9**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; grep-AC: `heroui-native` только в `src/shared/ui`, hex только в токенах, `StyleSheet.create` только в `shared/ui`, `shared/lib` в `src/pages` — 0, сеть в `src/pages`/`src/entities` — 0.

## Файлы/пути

- `src/pages/notes-list/ui/NotesListPage.tsx`, `.../ui/NotesListEmpty.tsx`, `.../ui/NotesListError.tsx` (при необходимости), `.../model/screenState.ts`, `.../index.ts`
- `src/entities/note/ui/NoteListRow.tsx`, `.../model/noteRowFormat.ts`, `.../model/__tests__/noteRowFormat.test.ts`
- `src/entities/session/ui/SessionNotice.tsx` (баннер `DEGRADED`), `src/features/auth/ui/SignOutButton.tsx`
- тесты: `src/pages/notes-list/model/__tests__/screenState.test.ts`
- `_bmad-output/implementation-artifacts/evidence/E2-S7-*.png`, `measurements.md` (раздел S2.7)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

```powershell
Select-String -Path (Get-ChildItem src\pages,src\entities -Recurse -Include *.ts,*.tsx).FullName -Pattern 'fetch\('        # пусто
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'heroui-native'                 # только src/shared/ui
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'StyleSheet\.create'            # только src/shared/ui
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'                  # пусто
```

Устройство:

```powershell
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity      # ×6, холодный старт
adb shell cmd connectivity airplane-mode enable                               # офлайн-сценарий
adb shell uiautomator dump /sdcard/ui.xml; adb pull /sdcard/ui.xml            # testID пометки
cmd /c "adb exec-out screencap -p > %TEMP%\E2-S7-light.png"
```

## Вне объёма

Открытие заметки и редактор, создание/удаление заметок, поиск, сортировки и фильтры, pull-to-refresh, корзина и restore, расписание и occurrence, новые темы, локализация, доступность сверх текущей, аналитика и Sentry, «пустые» виджеты и фичи.

## Ссылки на AD

- AD-24 — экран отрисовывается из БД без сетевого запроса.
- AD-26 — заголовок приходит из контентного слоя, экран его только читает.
- AD-41 — данные строки читаются через `entities/*`, эфемерное состояние — в React.
- AD-47 — плейсхолдер до скачанного контента; пометка о его отсутствии — часть UX-инварианта.
- AD-50 — `pages` не импортируют движки; `shared/ui` — единственный слой стилей.
- AD-51 — никакого клиентского кэша запросов: список читает SQLite.
- AD-52, AD-53 — только обёртки и семантические токены.
- AD-54, AD-55 — источник заголовков и причина состояния «контент не загружен» после вытеснения.

## Задачи (чеклист)

- [x] `screenState.ts`: «сессия + список → экран», тесты на все комбинации (`DEGRADED` не уводит на вход, `REJECTED` уводит).
- [x] `noteRowFormat.ts`: подписи `missing`/`unavailable`, тесты на `null`/`''`/`'   '`.
- [x] `NoteListRow`: заголовок, плейсхолдер, пометки с `testID`.
- [x] `NotesListPage`: окно в `useNoteContentPrefetch`, скелетоны/empty/error, баннер `DEGRADED`, sign-out в шапке.
- [x] Устройство: сценарий AC6 целиком, артефакты AC7, замеры AC8.
- [x] `measurements.md` § S2.7 + отчёт стори и коммит `feat(E2-S7): …`.

## Отчёт по сборке

Сборщик работал автономно (пользователя в сессии нет). Прогон: скилл `bmad-build`, маршрут —
реализация по готовой спеке (см. «Решения», п. 1). Дерево — от `918102d` (HEAD на входе),
базовая линия эпика в front matter (`8659389`) не переписывалась.

### Задачи по AC

| AC | Где | Чем доказано |
| --- | --- | --- |
| AC1 | `pages/notes-list/ui/NotesListPage.tsx` — чтение через `entities/workspace` + `entities/note`, без сети | Устройство: «Всего: 25», строки 25, скролл до последней (две последние заметки видны в кадре), дублей нет; `\bfetch\(` по `src/pages`+`src/entities` — **0** |
| AC2 | `entities/note/model/noteRowFormat.ts` (`NOTE_ROW_CONTENT_NOTICES`, `formatNoteContentNotice`, `formatNoteRow`, `resolveNoteRowContentState`), `entities/note/ui/NoteListRow.tsx`, `entities/note/model/useNoteContentPrefetch.ts` (`contentStateFor`) | `noteRowFormat.test.ts`: подписи `missing`/`unavailable` различаются текстом и `testID` (`note-row-content-missing` / `note-row-content-unavailable`), пустая строка заголовка невозможна для `null`/`''`/`'   '` × все состояния; устройство: `uiautomator dump` → `rid=note-row-content-missing text=контент не загружен` |
| AC3 | `pages/notes-list/model/screenState.ts` (+ тест), `ui/NotesListError.tsx`, `ui/NotesListEmpty.tsx`, `entities/session/ui/SessionNotice.tsx` | `screenState.test.ts`: **128 комбинаций** (2 × 4 сессии × 4 workspace × 4 списка); `DEGRADED` ни в одной не даёт `sign-in`, `REJECTED`/`LOGGED_OUT` — всегда `sign-in`; `loading`/`restoring` дают ровно 8 скелетонов (`NOTES_LIST_MIN_SKELETONS`); `empty` без повтора, `error` и `workspace-error` с повтором. Устройство: баннер «Нет связи — доступно только прочитанное» в авиарежиме, экрана входа нет |
| AC4 | `pages/notes-list/ui/NotesListPage.tsx` (`screen.showSignOut`), `features/auth/ui/SignOutButton.tsx` | Устройство: «Выйти» в шапке → подтверждение «Выйти и удалить данные с устройства?» (`sign-out-confirm`) → «Отмена»: состояние не изменилось (список, «Всего: 25», заголовки) → «Выйти»: экран входа, списка нет; затем вход выполнен заново. `showSignOut` = только `AUTHENTICATED`/`DEGRADED` (тест) |
| AC5 | `NotesListPage` (`onViewableItemsChanged` → `useNoteContentPrefetch`), отмена в `dispose` | Окно на устройстве: `[content] prefetch window=23` (7 видимых + 2 экрана вперёд, 2 заметки вне окна); `contentPrefetch.test.ts` — отмена области и пауза; Steiger `local/pages-no-shared-lib` — 0 нарушений, `shared/lib` в `src/pages` — 0 |
| AC6 | Устройство, release x86_64 | Сценарий ниже: чистая установка → вход → 25 заметок → prefetch (21+2 = 23 запроса `200`) → `am force-stop` + старт → заголовки на месте → авиарежим → список и заголовки читаются, баннер `DEGRADED`, экрана входа нет → сеть назад → `AUTHENTICATED`, проекция обновилась |
| AC7 | `_bmad-output/implementation-artifacts/evidence/E2-S7-*.png` | 4 скриншота (`light`, `dark`, `offline`, `content-missing`), сняты `cmd /c "adb exec-out screencap -p > …"`; PNG-сигнатура проверена (`89 50 4E 47`), `uiautomator dump` подтверждает `testID` пометки |
| AC8 | `measurements.md` § S2.7 | Холодный старт: **медиана 926 мс**, p90 1418 мс (n = 6, первый отброшен) при порогах ≤ 2000 мс и ≤ 2 × 654 = 1308 мс; скролл: **0.28 %** кадров > 33 мс (две серии по 720 кадров) при пороге ≤ 1 %. Серии под нагрузкой хоста (38.06 %) и контроль A/B на HEAD (39.86 %) опубликованы как отброшенные |
| AC9 | Гейты + grep | Все команды — код 0 (ниже); grep-AC — ниже |

### Сценарий AC6 на устройстве (дословно)

Стенд: `emulator-5554`, AVD `Pixel_9`, Android 17/API 37, x86_64, 4 ГБ RAM, `-gpu host`
(аппаратный GPU — требование AC8; см. «Отклонения» п. 1). APK: release, собран
`:app:assembleRelease -PreactNativeArchitectures=x86_64` из этого дерева, ставился
`adb install -r android\app\build\outputs\apk\release\app-release.apk`.

| # | Команда | Наблюдаемый результат |
| --- | --- | --- |
| 1 | `adb uninstall com.sasaafanasienka.notespacesapp` + `adb install -r …` (чистая установка) | `Success`; на экране `sign-in-screen` |
| 2 | `adb shell input text <email>` / `<password>` + тап «Войти» | Список: `notes-list-total` = «Всего: 25», 8 видимых строк, заголовки `staging hitl` |
| 3 | Прогрев prefetch (без действий пользователя) | logcat: `[content] prefetch window=23 requests=21 notModified=0 applied=21 bytes=1762 … snapshots=21`, затем `window=23 requests=1 applied=2 … snapshots=23` — 23 из 25 заметок скачаны, две вне окна |
| 4 | `adb shell cmd connectivity airplane-mode enable` | — |
| 5 | `adb shell am force-stop …` + `adb shell am start -W …` | `TotalTime: 948`; список на месте: «Всего: 25», заголовки `staging hitl`, `session-notice-degraded` = «Нет связи — доступно только прочитанное…»; `sign-in-screen` отсутствует |
| 6 | Скролл до дна списка | Две заметки вне окна: плейсхолдер «Текст от 11 нояб. 2026» + пометка «контент не загружен» (`rid=note-row-content-missing`, 2 узла) |
| 7 | `adb shell cmd connectivity airplane-mode disable`, пауза 15 с | Баннер исчез (`AUTHENTICATED`), `sign-in-screen` нет, `[content] prefetch window=23 …`, у ранее пустых строк появились заголовки `staging hitl` |
| 8 | Повторный вход после проверки выхода (AC4) | Список снова «Всего: 25», заголовки, `sign-out` в шапке |

`uiautomator dump` (шаг 6), фрагмент: `rid=note-row-content-missing text=контент не загружен
bounds=[86,1890][994,1953] class=android.widget.TextView` — и второй такой же узел.

### Проверено с кодами возврата

```
npx tsc --noEmit                                   -> 0 (без вывода)
npx oxlint                                         -> 0 (Found 0 warnings and 0 errors, 180 файлов)
npx steiger ./src                                  -> 0 (No problems found)
npx vitest run                                     -> 0 (Test Files 49 passed, Tests 577 passed)
npm run ci                                         -> 0
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 -> 0 (BUILD SUCCESSFUL in 2m 13s)
adb -s emulator-5554 install -r app\build\outputs\apk\release\app-release.apk -> Success
adb -s emulator-5554 uninstall com.sasaafanasienka.notespacesapp  -> Success
node scripts/measure-frames.mjs (два тихих прогона) -> 0.28 % кадров > 33 мс
```

Тестов стало больше на 1 файл и 35 тестов относительно `918102d` (было 48 / 542):
`screenState.test.ts` (20 тестов на 128 комбинаций) и новые тесты `noteRowFormat.test.ts`.

grep-AC:

```
fetch( в src\pages + src\entities (буквально)     -> 2 совпадения: useNoteContentPrefetch( — это имя хука, не вызов сети
(?<![A-Za-z])fetch( в src\pages + src\entities      -> 0
heroui-native вне src\shared\ui (app + src)       -> 0
StyleSheet.create (app + src)                     -> 0
hex-цвета вне src\shared\ui\tokens (app + src)    -> 0
shared/lib в src\pages                            -> 0
```

### Решения

1. **Спека уже была готова — планирование не переснималось.** Front matter стори вёл её как
   `status: drafted`; это не значение словаря `bmad-build`, и по маршруту «есть AC/файлы/проверка,
   правок плана не требуется» работа шла сразу реализацией (шаг 3), без нового шага 2 и его
   checkpoint'а: пользователя в сессии нет, а AC, файлы, «вне объёма» и «Задачи» в файле уже
   заполнены нарезкой. Это отклонение от буквы маршрутизации, а не от объёма.
2. **Состояние экрана — чистое ядро в `pages/notes-list/model/screenState.ts`, а не ветвления в
   JSX.** В стеке нет рендерера (инвариант 3 эпика), поэтому «`DEGRADED` не уводит на вход,
   `REJECTED` уводит» доказывается тестом на 128 комбинациях, а не глазами. `pages` при этом
   импортирует только типы `entities/*` — Steiger и grep зелёные.
3. **Состояние контента строки считается в `entities/note`, а не хуком на строку.** `useNoteContent`
   на каждую строку сделал бы N чтений SQLite и — главное — пометил бы каждую видимую заметку как
   открытую (`setOpenNoteId`), а это ломает защиту от вытеснения (AD-55, E2-S6 AC2). Поэтому
   `useNoteContentPrefetch` отдаёт `contentStateFor(note)`: проекция + реестр недоступности, без
   сети и без базы. Чистая часть (`resolveNoteRowContentState`) покрыта тестами.
4. **Отдельная подпись на состояние, а не один текст.** `missing` — «контент не загружен»
   (подождите окна префетча), `unavailable` — «контент не загружен, нужна сеть» (вытеснено или
   отказ: без сети не вернуть). Различимость закреплена `testID`, чтобы проверка на устройстве не
   зависела от формулировки.
5. **`availabilityEpoch` в результате хука.** Отметки недоступности живут в реестре в памяти и
   меняются во время пачки prefetch, не трогая ни `titles`, ни размер окна; без счётчика строка
   осталась бы «ещё не скачано» после отказа сервера. Счётчик меняет идентичность
   `contentStateFor`, и `FlashList` перерисовывает видимые ячейки.
6. **Sign-out — отдельной строкой шапки.** При подтверждении кнопка разворачивается в текст с
   двумя кнопками; в одной строке с заголовком «Заметки» это сжимало заголовок. Поведение
   (подтверждение, отмена, выход) — из E2-S2, не переделывалось.
7. **Экран ошибки вынесен в `NotesListError`.** Три состояния (нет личного workspace, отказ
   резолва, отказ чтения) отличаются только текстом и наличием повтора; один компонент держит
   вёрстку в `shared/ui` и `testID` для устройства.
8. **Тексты приведены к формулировкам AC.** Баннер `DEGRADED` теперь говорит «Нет связи —
   доступно только прочитанное…» (AC3), пустое состояние — «В этом workspace пока нет заметок»
   (AC3: пустой workspace — не ошибка).
9. **Замер скролла публикуется двумя парами серий.** На загруженном хосте и S7, и HEAD дают
   38–40 % кадров > 33 мс; на тихом — 0.28 % у S7. Чтобы это не выглядело подгонкой, в
   `measurements.md` опубликованы обе пары, отброшенные серии и контроль A/B на APK из HEAD.
10. **Эмулятор перезапущен с `-gpu host`.** AC8 требует аппаратный GPU; это тот же приём, что в
    S1.6 («контрольный замер на аппаратном GPU»). Эмулятор оставлен в этом режиме — он нужен
    E2-S8, а софтверные числа сохранены в `measurements.md` как худшая граница.

### Отклонения

1. **Эмулятор поднят с `-gpu host`, а не `swiftshader_indirect`.** Причина — AC8 («на аппаратном
   GPU»); проверка сценария AC6 и скриншоты сняты на том же стенде. `adb`-команды и пакет не
   менялись.
2. **Для атрибуции скролла временно ставился APK из HEAD.** Правки S7 убирались в `git stash`
   (только `src`/`app`), собирался и ставился release из `918102d`, снималась серия, затем stash
   возвращён, дерево пересобрано и переустановлено. Никаких коммитов из этого не делалось; на
   устройстве в итоге стоит APK из этого дерева.
3. **В `NoteContentPrefetchResult` добавлены `contentStateFor` и `availabilityEpoch`.**
   `shared/lib/content/*` не менялся: реестр недоступности уже отдавался наружу
   (`readContentUnavailableReason`), не хватало только потребителя в срезе.
4. **`entities/note/index.ts` экспортирует чистое ядро строки** (`formatNoteRow`,
   `formatNoteContentNotice`, `NOTE_ROW_CONTENT_NOTICES`, `resolveNoteRowContentState`) и тип
   `NoteRowContentState`. Это нужно и строке, и `pages` (тип пропа), и тестам; второго источника
   правды не появилось — публичный API среза расширен, а не продублирован.
5. **`NoteListRow.contentState` имеет значение по умолчанию `missing`.** Это честное состояние
   строки до первого окна префетча; единственный потребитель (страница) всегда передаёт реальное.
6. **Формулировка AC9 «`Select-String` по `fetch(` даёт 0» буквально не выполняется:** шаблон
   ловит `useNoteContentPrefetch(`. Содержательное требование («экран не делает сетевых вызовов»)
   проверено шаблоном с границей слова: 0 совпадений. Формулировку AC стоит уточнить в E2-S8.
7. **Отчёт и замеры пишутся в файлы стори и `measurements.md`**, как требует эпик (NFR6); числа
   продублированы в отчёте только как ссылка на разделы S2.7.
8. **`evidence/E2-demo-emulator-2026-11-12.png` не коммитился** — файл оркестратора, остаётся
   неотслеживаемым.

### Открытые вопросы

1. **Замер прокрутки на загруженном хосте недостоверен.** 38–40 % кадров > 33 мс получены и на
   S7, и на HEAD: это фон сборщика (браузер, фоновые процессы, 4 vCPU у эмулятора), а не код.
   Числа в `measurements.md` разделены на «тихие» и «отброшенные», но правило «скролл мерить
   только на тихом стенде» стоит внести в методику явно — иначе следующая стория снова получит
   число про браузер.
2. **Состояние `unavailable` не воспроизведено на устройстве.** При 25 заметках и бюджете 64 MiB
   вытеснения нет, staging отдаёт `200`/`304`, заметки с `404` в приёмке нет. Подпись проверена
   тестами (`noteRowFormat.test.ts`, `screenState` не при чём) и проводкой `contentStateFor`, но
   не скриншотом. Кандидат в E2-S8: показать строку `unavailable` синтетически (приёмочный
   сценарий вытеснения или одноразовая заметка с `404`) — запись добавлена в `deferred-work.md`.
3. **Реестр недоступности живёт в памяти.** После перезапуска процесса вытесненная заметка с
   сохранённым `notes.title` читается строкой как `loaded`: заголовок есть (AD-55 разрешает
   сохранять проекцию и `title`), а пометка «нужна сеть» появится только после первого неудачного
   `GET`. Это согласовано с `content/state.ts` (E2-S4) и AD-55, но если продукт хочет видеть
   «контент не загружен» сразу после вытеснения и перезапуска, потребуется персистентное состояние
   контента — отдельное решение, а не правка этой стори.
4. **Плейсхолдеры на устройстве видны только за пределами прогретого окна.** AC6 говорит
   «плейсхолдеры сменяются заголовками по мере prefetch»; фактически при входе окно из 23 id
   скачивается быстрее, чем пользователь успевает увидеть первую строку, поэтому плейсхолдеры
   наблюдаются у 2 заметок вне окна (и в авиарежиме — у всех, что не скачаны). Поведение
   соответствует AD-47/AD-54, но формулировку AC6 в E2-S8 стоит читать именно так.

### Review Triage Log

Обзор сделан по диффу (`git diff 918102d`, включая неотслеживаемые файлы). Субагентов в этой
сессии нет (глубина делегирования исчерпана), поэтому три роли — adversarial, edge-case,
verification — сыграны одним проходом; это тот же приём, что в отчёте E2-S6.

| # | Находка | Проверка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | На экранах `error`/`workspace-error` одновременно рисовались баннер «Не удалось обновить заметки» и блок ошибки: два красных текста и две кнопки повтора | `NotesListPage`: `refreshBanner` не зависел от `screen.kind`; при `workspace.error` и отказе первого чтения оба блока рендерились | `low` | **patch** — баннер не показывается на экранах ошибки (`screen.kind` в зависимостях); тесты и гейты перепрогнаны |
| 2 | Строка состояния контента нигде не проверяется end-to-end: `contentStateFor` — замыкание в хуке, рендерера в стеке нет, `unavailable` на устройстве недостижим | `noteRowFormat.test.ts` покрывает чистую функцию; реестр недоступности проверен в `content/state` тестах S4/S6; проводка «реестр → проп строки» — только на устройстве, и только для `missing`/`loaded` | `medium` | **defer** — сценарий `unavailable` вынесен в `deferred-work.md` для E2-S8 (синтетическое вытеснение или `404`) |
| 3 | Буквальная проверка AC9 (`Select-String 'fetch('`) даёт 2 совпадения — на `useNoteContentPrefetch(` | Совпадения — имя хука; `\bfetch\(` даёт 0; в `src/pages`/`src/entities` нет ни `globalThis.fetch`, ни `createFetchTransport` | `false` (для утверждения «экран делает сетевой вызов») | отклонено; неточность формулировки AC — «Отклонения» п. 6 |
| 4 | `NoteListRow.contentState` по умолчанию `missing`: забытый проп покажет «контент не загружен» у скачанной заметки | Единственный потребитель — страница, всегда передаёт значение; умолчание описывает состояние до первого окна префетча и задокументировано | `false` | отклонено |
| 5 | `availabilityEpoch` увеличивается на каждом обновлении окна (в т.ч. пустого), то есть даёт лишний рендер на шаг прокрутки | Рендеры ограничены сменой `visibleKey`; замер прокрутки на тихом стенде — 0.28 % > 33 мс, `Number Slow UI thread: 0`; в простое 0 кадров | `low` | отклонено: лечение (перенос окна в движок без состояния React) дороже пользы, бюджет кадра выполнен |
| 6 | Ветка `screen.kind === 'restoring'` в странице недостижима: gate в `app/_layout.tsx` при `restoring` показывает свой экран | `app/_layout.tsx`: `if (restoring) return <SessionRestoringScreen/>`; страница в этот момент не монтируется | `false` | отклонено: функция тотальна и защищает от вспышки «нет заметок» |
| 7 | Обновление ячеек после смены `contentState` держится на идентичности `renderItem` (`FlashList` не получает `extraData`) | На устройстве заголовки и пометки появляются после prefetch/прокрутки; та же механика работала в E2-S5 для `titles` | `false` (наблюдаемое поведение) | отклонено; если появится третий источник пропсов — добавить `extraData` |
| 8 | После перезапуска процесса вытесненная заметка показывается как `loaded`, если `notes.title` сохранился; «нужна сеть» появится только после неудачного `GET` | `content/state.ts`: реестр в памяти, документировано в E2-S4; AD-55 прямо сохраняет проекцию и `title` после вытеснения | `low` | отклонено как «принятое следствие AD-55»; записано в «Открытые вопросы» п. 3 |
| 9 | `NotesListError.tsx` и `pages/notes-list/model/` — новые файлы, которых не было в списке «Файлы/пути» | Список стори: `.../ui/NotesListError.tsx` («при необходимости») и `.../model/screenState.ts` — оба названы | `false` | отклонено |
| 10 | Подтверждение выхода — встроенный блок, а не системный диалог; на узком экране текст и две кнопки могут не поместиться | На устройстве (411 dp): `sign-out-confirm` = `[352,300][1038,489]`, текст и обе кнопки видны целиком, отмена и подтверждение отработали | `false` | отклонено (решение E2-S2, AC4 не требует системного диалога) |

Сводно: один `patch` (исправлен в этой же стории), один `defer` (сценарий `unavailable` в
E2-S8), остальное отклонено по проверке. Циклов возврата (loopback) не потребовалось:
`intent_gap`/`bad_spec` не выявлены.
