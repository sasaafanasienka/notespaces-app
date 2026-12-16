# NoteSpaces

Android-приложение для заметок с offline-first подходом: личные и общие пространства (workspace), rich-text редактор на Yjs, чеклисты, расписания и календарь, корзина и приглашения в пространства. Данные хранятся локально в SQLite и синхронизируются с сервером; приложение написано на Expo (React Native).

## Установка через Obtainium

1. Установите [Obtainium](https://github.com/ImranR98/Obtainium/releases) (если ещё не установлен).
2. В Obtainium нажмите **+** и укажите URL этого репозитория:

   ```
   https://github.com/sasaafanasienka/notespaces-app
   ```

3. Obtainium найдёт последний релиз и APK в ассетах. Установите приложение.
4. Дальше Obtainium будет сам проверять новые релизы и предлагать обновления.

APK из релизов подписан тем же ключом, что и локальные сборки 1.0.0, поэтому обновления ставятся поверх уже установленной версии без удаления данных. Для следующих релизов нужно сохранять тот же ключ подписи.

## Проверки

```powershell
npm ci
npm run ci   # typecheck, lint, steiger, тесты
```

## Сборка release APK

Нужны Node.js (22+), Android SDK и JDK 21. Нативный проект `android/` в репозиторий не входит и генерируется Expo:

```powershell
npm ci
npx expo prebuild --platform android
cd android
.\gradlew.bat :app:assembleRelease --console=plain
```

APK появится в `android/app/build/outputs/apk/release/app-release.apk`.

Release-сборка в сгенерированном проекте подписывается локальным `android/app/debug.keystore`. Чтобы обновления через Obtainium устанавливались поверх предыдущих версий, этот же ключ нужно сохранять между релизами.

## Выпуск новой версии

Версию нужно поднять одновременно в четырёх местах:

- `app.json` — `expo.version` и `expo.android.versionCode` (versionCode всегда увеличивается);
- `package.json` и `package-lock.json` — поле `version`;
- `src/shared/config/app.ts` — `APP_VERSION`.

Затем собрать APK по инструкции выше, убедиться, что подпись прежняя, и создать GitHub Release с тегом `vX.Y.Z`, приложив APK как ассет (например, `builds/NoteSpaces-X.Y.Z.apk`).

## Структура

- `app/` — маршруты Expo Router.
- `src/` — код приложения по слоям: `entities`, `features`, `pages`, `widgets`, `shared`, `protocol`.
- `contracts/` — контракт API.
- `scripts/` — вспомогательные dev-скрипты.
- `_bmad/`, `_bmad-output/`, `.agents/` — материалы планирования и агентные инструкции проекта.

Сборка подключается к staging-бэкенду (`src/shared/config/env.ts`). Для входа нужен аккаунт, зарегистрированный на этом бэкенде.
