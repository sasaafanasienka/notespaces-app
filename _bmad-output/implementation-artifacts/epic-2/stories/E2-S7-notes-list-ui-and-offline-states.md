---
story: E2-S7
epic: 2
title: "Экран списка — реальная проекция, заголовки по мере prefetch, пометка «контент не загружен», состояния и sign-out"
status: drafted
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

- [ ] `screenState.ts`: «сессия + список → экран», тесты на все комбинации (`DEGRADED` не уводит на вход, `REJECTED` уводит).
- [ ] `noteRowFormat.ts`: подписи `missing`/`unavailable`, тесты на `null`/`''`/`'   '`.
- [ ] `NoteListRow`: заголовок, плейсхолдер, пометки с `testID`.
- [ ] `NotesListPage`: окно в `useNoteContentPrefetch`, скелетоны/empty/error, баннер `DEGRADED`, sign-out в шапке.
- [ ] Устройство: сценарий AC6 целиком, артефакты AC7, замеры AC8.
- [ ] `measurements.md` § S2.7 + отчёт стори и коммит `feat(E2-S7): …`.
