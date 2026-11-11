# Environment notes — NoteSpaces Mobile epic 1

Дата: 2026-11-11. Машина: Windows, Node 22.23.4, JDK 21 (Android Studio JBR), Android SDK с NDK 27.1.12297006, CMake 3.22.1, Gradle 9.4.1, AGP из Expo SDK 58.

Эти изменения — окружение, не код приложения. В репозитории они не коммитятся (кроме этой заметки); без них нативная сборка на этой машине не проходит.

## 1. Node

Spine требует Node 24.x (минимум 24.3). В среде доступен **Node 22.23.4**. Все инструменты гейта (Expo 58, oxlint 1.93.0, steiger 0.10.0, vitest 5.1.0) работают на нём: `engines` Expo допускает `^22.13.0`, vitest — `^22.12.0`, steiger — `>=22.18.0`. Отклонение зафиксировано в отчёте; менять версию Node в среде не стали.

## 2. SDK без пробелов в пути

Причина падения нативной сборки: путь `C:\Users\Sasa Afanasienka\AppData\Local\Android\Sdk` содержит пробел. CMake/Ninja сокращали путь компилятора до 8.3-имени `CLANG_~1.EXE`; clang определяет режим C++ по имени исполняемого файла и запускался как C-драйвер, поэтому не линковал libc++. Симптом:

```
ld.lld: error: undefined symbol: std::__ndk1::mutex::lock()
```

Решение: junction без пробелов.

```powershell
New-Item -ItemType Junction -Path C:\AndroidSdk -Target "$env:LOCALAPPDATA\Android\Sdk"
```

`android/local.properties`:

```
sdk.dir=C\:\\AndroidSdk
```

Перед Gradle:

```powershell
$env:ANDROID_HOME='C:\AndroidSdk'
$env:ANDROID_SDK_ROOT='C:\AndroidSdk'
$env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'
```

После этого в `rules.ninja` линкер — полный `clang++.exe`, и `librnscreens` собирается.

## 3. Ninja 1.13.1 для длинных путей

C++-пути reanimated длиннее 260 символов; Ninja 1.10.2 из CMake 3.22.1 падал на `mkdir(...): No such file or directory`. `CMAKE_OBJECT_PATH_MAX` и сборка через junction/subst не помогли (Gradle канонизирует путь). Решение: заменить ninja в SDK на 1.13.1 (оригинал сохранён как `ninja.exe.orig`).

```powershell
# однократно, SDK-локально
Invoke-WebRequest https://github.com/ninja-build/ninja/releases/download/v1.13.1/ninja-win.zip -OutFile ninja-win.zip
Expand-Archive ninja-win.zip -DestinationPath .
Copy-Item .\ninja.exe "$env:ANDROID_HOME\cmake\3.22.1\bin\ninja.exe" -Force
```

## 4. Эмулятор

AVD `Pixel_9`, Android 17 (API 37), x86_64. Изначально 2 ГБ RAM — release-приложение убивалось `LOW_MEMORY` до первого кадра. Поднято до 4 ГБ (`hw.ramSize=4096`, `vm.heapSize=512`) и перезапущено:

```powershell
adb emu kill
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd Pixel_9 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save -memory 4096
```

## 5. Сборка

```powershell
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
```

- Debug: ~2 минуты, APK `android/app/build/outputs/apk/debug/app-debug.apk`.
- Release: ~9 минут, APK `android/app/build/outputs/apk/release/app-release.apk`; подписан debug-keystore из `android/app/build.gradle`, поэтому устанавливается на эмулятор.
- `android/` и `ios/` в `.gitignore`; `local.properties` тоже не коммитится.

## 6. Шаблон Expo

`create-expo-app@5.0.0` в этой среде нерабочий (bundled `create-expo` требует несуществующий `@expo/env.boolish`). Каркас взят из официального `expo-template-default@58.0.32` (dist-tag `sdk-58`), демо-исходники удалены, маршруты — в корневом `app/`. Зафиксировано в отчёте S1.

## 7. Проверка запуска

```powershell
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
cmd /c "adb exec-out screencap -p > %TEMP%\shot.png"
```

На 4 ГБ release-сборка доходит до первого кадра; на 2 ГБ процесс убивался по памяти.
