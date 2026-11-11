# Epic 1 — Walking skeleton мобильного клиента NoteSpaces: итоговый отчёт

Дата: 2026-11-11. Репозиторий: `C:\DIY\notespaces\notespaces-app`, ветка `master`.
Эпик нарезан скиллом `bmad-create-epics-and-stories` на 6 стори и реализован последовательно
шестью отдельными сборщиками `bmad-build`; после каждой стори гонялись четыре гейта и делался
коммит с её id.

## 1. Итог

Эпик закрыт: от пустого репозитория до release-приложения, которое офлайн открывает список из
1000 заметок из SQLite, листается до последней строки и не делает ни одного сетевого вызова.
Все шесть стори в статусе `done`, рабочее дерево чистое, все гейты зелёные.

| Стори | Коммит | Статус |
| --- | --- | --- |
| E1-S1 — каркас Expo + четыре гейта | `f946272` | done |
| E1-S2 — токены (один источник → CSS + TS) | `5c1393c` | done |
| E1-S3 — HeroUI за `shared/ui`, провайдеры, методика замеров | `b0237a2` | done |
| E1-S4 — SQLite, WAL, миграции | `e718b24` | done |
| E1-S5 — репозиторий, keyset-пагинация, сид 1000 | `22c77e1` | done |
| E1-S6 — экран списка, FlashList, замеры 1000 строк | `da6f062` | done |

Планировочные артефакты: [`epics.md`](../planning-artifacts/epics.md),
[`PRD.md`](../planning-artifacts/PRD.md) (производный),
[`Architecture.md`](../planning-artifacts/Architecture.md) (производный от spine),
[`epic-1-slicing-report.md`](epic-1-slicing-report.md).

**Архитектурное решение после приёмки:** принят **AD-54** — bootstrap-контент по
`GET /notes/{noteId}/content`, prefetch окном, ETag, бюджет 12 MiB; AD-47 сохраняет UX-инвариант,
его транспортная часть заменена. Q-1 и Q-2 закрыты, Q-3 повышен в приоритете. Код эпика 1 не
менялся: экран списка уже совместим с этим транспортом.

## 2. Критерии приёмки эпика

| Критерий | Результат | Доказательство |
| --- | --- | --- |
| Холодный старт с 1000 заметок открывает список; числа в отчёте | **Выполнен.** Медиана **654 мс**, p90 **704 мс** на аппаратном GPU; на софтверном GPU — медиана 994 мс, p90 1022 мс. Порог 2000 мс. | [`measurements.md`](measurements.md), разделы S1.3 и S1.6 |
| Скролл 1000 строк без заметных пропусков кадров; методика и результат | **Выполнен на аппаратном GPU:** 0 % кадров > 33 мс, 0 пропущенных vsync, стабильные ~54 fps, пройдены все 1000 строк за 37 с. На софтверном GPU критерий не выполнялся (8.5–23.7 % > 33 мс) — это худшая граница стенда, а не регрессия кода. | [`measurements.md`](measurements.md), разделы «S1.6 — скролл 1000 строк» и «S1.6 — контрольный замер на аппаратном GPU» |
| Одна команда гоняет tsc, oxlint, steiger и vitest | **Выполнен.** `npm run ci` → 0. | ниже, §4 |
| `grep` подтверждает: нет `heroui-native` вне `shared/ui`, нет hex вне токенов | **Выполнен.** Все пять границ — 0 совпадений. | ниже, §3 |
| Итоговый отчёт: стори, замеры, отклонения, открытые вопросы | **Этот файл** | — |

Дополнительно проверено: дно списка — 1000-я заметка «Встреча 1000», дополнительный свайп не
меняет UI; в авиарежиме список открывается и листается; `Всего: 1000` берётся из `count`, а не
из длины массива в памяти.

## 3. Доказательство границ (фактический вывод)

Команды выполнялись на закоммиченном дереве (`git grep`), вывод приведён дословно.

```text
=== heroui-native outside src/shared/ui ===
NONE
=== hex outside token layer ===
NONE
=== StyleSheet.create outside shared/ui ===
NONE
=== network calls (fetch/XMLHttpRequest/axios/NetInfo) ===
NONE
=== pages -> shared/lib ===
NONE
```

- `heroui-native` встречается только в `src/shared/ui/**`; `app/providers` импортирует
  `UiProvider` из `@/shared/ui`.
- Hex-значения есть только в `tokens/tokens.json`, `global.css` и сгенерированном
  `src/shared/ui/tokens/tokens.generated.ts`; в `app/` и остальном `src/` — ноль.
- `StyleSheet.create` — только внутри `src/shared/ui`.
- Сетевых вызовов в `app/` и `src/` нет вообще.
- `pages` не импортируют движки `shared/lib`; за это отвечает правило steiger
  `local/pages-no-shared-lib` (inline-плагин в `steiger.config.ts`).

## 4. Одна команда

`package.json`:

```json
"ci": "npm run typecheck && npm run lint && npm run steiger && npm run test"
```

Фактический прогон на финальном дереве:

```text
npx tsc --noEmit        → 0
npx oxlint              → 0 (0 warnings, 0 errors, 64 files, 97 rules)
npx steiger ./src       → 0 (No problems found)
npx vitest run          → 0 (11 files, 110 tests)
npm run ci              → 0
```

`npx steiger` без аргумента падает с `ERR_TTY_INIT_FAILED`: CLI пытается интерактивно выбрать
корень. Это свойство steiger 0.10.0; гейт использует `steiger ./src` (и `npm run steiger`).

## 5. Замеры

Полная методика, команды и все серии — в [`measurements.md`](measurements.md). Сводка:

| Метрика | Софтверный GPU (swiftshader) | Аппаратный GPU (RTX 3050) |
| --- | --- | --- |
| Холодный старт, медиана | 994 мс | **654 мс** |
| Холодный старт, p90 | 1022 мс | **704 мс** |
| Кадры > 33 мс при скролле 1000 строк | 8.5 % / 18.4 % / 23.7 % | **0.00 %** |
| Пропущенные vsync | 0 | **0** |
| Медиана кадра | 15.1–18.0 мс | 17.8 мс (стабильные ~54 fps) |
| Janky frames (`gfxinfo`) | 28.3 % | 2.46 % |

Стенд: AVD `Pixel_9`, Android 17 (API 37), x86_64, 4 ГБ RAM, release APK, 1000 заметок в базе.
Скролл на аппаратном GPU: прогрев до «Встреча 1000» и обратно, `gfxinfo reset`, 60 флингов за
37 с, 6 дампов `framestats`, 714 кадров. Расчёт — `scripts/measure-frames.mjs`.

## 6. Отклонения от spine и плана (с причиной)

1. **Node 22.23.4 вместо 24.x.** Spine требует Node 24 (минимум 24.3), в среде доступен 22.23.4.
   Expo 58 (`^22.13.0`), vitest 5 (`^22.12.0`) и steiger (`>=22.18.0`) на нём работают; все гейты
   зелёные. Менять runtime среды не стали — это ограничение машины, не кода.
2. **`create-expo-app@5.0.0` нерабочий в этой среде.** Bundled `create-expo` требует
   несуществующий `@expo/env.boolish`. Каркас взят из официального `expo-template-default@58.0.32`
   (dist-tag `sdk-58`), демо-исходники удалены. Стек и версии — из spine.
3. **`app/providers` и запрет `heroui-native` вне `shared/ui`.** AD-52 говорит «провайдеры в
   app/providers», NFR4 — «ни одного импорта кита вне shared/ui». Разрешено обёрткой
   `UiProvider` в `src/shared/ui/provider`: `app/providers` импортирует только её и
   `GestureHandlerRootView`. Кит остаётся за границей `shared/ui`, grep-AC проходит без исключений.
4. **`GestureHandlerRootView style={{ flex: 1 }}` вне `shared/ui`.** Требование
   gesture-handler; это не стилизация UI, а единственный inline-style вне `shared/ui`.
   Зафиксировано комментарием в `app/providers/index.tsx`; `StyleSheet.create` снаружи нет.
5. **Срез `entities/note` и точечное отключение `fsd/insignificant-slice`.** AD-50 запрещает
   странице импортировать `shared/lib`, а `entities` нельзя создавать пустым. Срез создан под
   единственного потребителя — экран списка; правило `fsd/insignificant-slice` отключено только
   для `src/entities/note/**` с комментарием в `steiger.config.ts`.
6. **`app/providers/index.tsx` для Expo Router — это файл маршрута.** Роутер предупреждает
   «Route … is missing the required default export» в dev. На release-сборку и экран это не
   влияет; вынесено в открытые вопросы, а не переименовано молча (AD-52 задаёт путь).
7. **Debug-сборка на этом стенде требует Metro на 8888 + `adb reverse tcp:8081 tcp:8888`.**
   Порт 8081 попадает в исключённый диапазон Windows; это особенность машины. Для замеров
   использовалась release-сборка, где Metro не нужен.
8. **Release подписан debug-keystore, applicationId `com.sasaafanasienka.notespacesapp` —
   плейсхолдер.** Нужен для установки на эмулятор; решение по release-подписи и application id
   относится к AD-45 и не входило в эпик.
9. **`expo-secure-store` 58.0.2 не установлен.** В эпике нет сессии и авторизации; пин остаётся
   в стеке для следующего эпика.
10. **WAL и `busy_timeout` проверены через `node:sqlite`, не на устройстве.** Нативная сборка в
    S4 не требовалась; первый честный прогон на устройстве — S5/S6 (список читается, БД
    работает), но отдельного device-теста `PRAGMA journal_mode` нет.
11. **Тесты хука списка — по чистому ядру, без рендера.** В закреплённом стеке нет
    `react-test-renderer`/`@testing-library/react-native`; добавление библиотеки расширило бы
    стек. Логика вынесена в `notesListState.ts` и покрыта 29 тестами, хук — тонкая привязка.
12. **Даты сида все в одном дне (31 дек. 2025 / 1 янв. 2026).** Сид детерминирован и вычитает
    минуты из фиксированной базы; для замеров это не важно, но визуально даты повторяются.
    Косметика, не отклонение от контракта.
13. **Опциональные peer-зависимости HeroUI (`@gorhom/bottom-sheet`, `expo-blur`) не ставились.**
    Провайдер, `Typography`, `Button` и `Skeleton` работают без них; устанавливать «на будущее»
    противоречит AD-50.
14. **Ревью-слои выполнялись инлайном.** На глубине делегирования субагенты для
    `blind-hunter`/`edge-case-hunter`/`verification-gap` недоступны; находки и вердикты
    записаны в `## Review Triage Log` каждой стори. Это отклонение процедуры, а не объёма.

## 7. Открытые вопросы

1. **Q-1 закрыт после приёмки эпика.** Контракт 1.1.0 содержит
   `GET /v1/notes/{noteId}/content` (`operationId: getNoteContent`, ETag `ncb1`, 304). Принят
   **AD-54**: bootstrap-контент по HTTP, prefetch окном (видимые + 1–2 экрана), ≤2–4 параллельных
   запроса и ≤10/с, ETag-кэш, бюджет 12 MiB на сессию по умолчанию; WebSocket остаётся только для открытой
   заметки. AD-47 сохраняет UX-инвариант (плейсхолдер до скачанного контента), его транспортная
   часть заменена AD-54. Q-2 также закрыт спайком TypeScript 7.0.2; Q-3 повышен в приоритете:
   бюджет и вытеснение контента обязательны до включения prefetch’а. Код Epic 1 не менялся —
   экран списка уже совместим с обоими транспортами.
2. **AD-52 против NFR4.** Формулировку «провайдеры в app/providers» стоит уточнить: провайдер
   кита импортируется в `shared/ui`, а `app/providers` только композирует. Текущее решение
   проходит обе проверки, но AD стоит привести к факту.
3. **`app/providers` как маршрут Expo Router.** Нужно решение: оставить предупреждение, добавить
   default-export-заглушку или перенести провайдеры за пределы `app/` (изменив AD-52).
4. **54 fps на аппаратном GPU — это «без заметных пропусков»?** Пропущенных vsync 0, кадры > 33 мс
   0 %, но каждый кадр ~17.8 мс. Если критерий требует именно 60 fps, нужен отдельный порог и,
   возможно, оптимизация строки/списка.
5. **Источник `workspaceId`.** Сейчас `DEFAULT_WORKSPACE_ID = 'seed-workspace-a'`; с появлением
   сессии (S7) его заменит реальный workspace. До этого список показывает только сид.
6. **Дата в таймзоне устройства, а не серии (AD-40).** В эпике нет расписания; при появлении
   schedule формат `updated_at`/`localDate` нужно пересмотреть.
7. **`raw_json` пере-сериализуется.** Для S7 может понадобиться байт-в-байт сохранение
   неизвестных полей; сейчас JSON парсится и сериализуется заново.
8. **Курсор не привязан к workspace/фильтру.** Вызывающий получает непрозрачную строку; передача
   курсора от другого workspace вернёт пустую страницу, а не ошибку. Задокументировано в S5.
9. **Строки с неизвестным `lifecycle` невидимы всем фильтрам.** `listByWorkspace` принимает
   только `READY`/`TOMBSTONED`; неизвестное значение enum (AD-38) сохраняется, но не читается.
10. **Нет автоматического гейта границы NFR4.** Проверка — ручной `grep` в AC; в CI она не
    зашита. Если граница важна постоянно, нужен скрипт/правило.

## 8. Что сознательно не делалось

Sync-движок, outbox, realtime, Yjs, редактор, авторизация, онбординг, TanStack Query (AD-51),
поиск, корзина/restore, расписание и occurrence, префетч контента, создание/удаление заметок из
UI, бинарные вложения, Sentry, `expo-secure-store`. Пустых `widgets`, `features` и «запасных»
таблиц нет.

## 9. Воспроизведение

```powershell
npm ci
npm run ci                 # tsc + oxlint + steiger + vitest

# release-сборка (окружение — см. environment-notes.md)
$env:ANDROID_HOME='C:\AndroidSdk'; $env:ANDROID_SDK_ROOT='C:\AndroidSdk'
$env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain

adb install -r app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
```

Сид 1000 заметок — debug-сборка, deep link `notespaces://dev-seed`, кнопка «Заполнить 1000
заметок»; release устанавливается поверх (`adb install -r`), данные сохраняются. Подробности
окружения (junction без пробелов, Ninja 1.13.1, 4 ГБ RAM, `-gpu host`) —
[`environment-notes.md`](environment-notes.md).

## 10. Артефакты

- [`measurements.md`](measurements.md) — методика, все серии, вердикты.
- [`environment-notes.md`](environment-notes.md) — почему сборка на этой машине требует
  space-free SDK и Ninja 1.13.1.
- [`stories/`](stories/) — шесть стори с отчётами и Review Triage Log.
- [`evidence/`](evidence/) — скриншоты light/dark, дно списка, S3-темы.
- [`deferred-work.md`](deferred-work.md) — отложенное по ходу эпика.
