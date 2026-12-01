---
title: 'Две надёжные npm-команды: Android-эмулятор и USB-устройство'
type: 'chore'
created: '2026-12-01'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Ежедневный старт Android-дева превращается в час танцев: `dev:android` поднимает Metro в режиме Expo Go, делает `am start` без перезапуска процесса и часто цепляет не то устройство или уже установленный APK со старым JS — правки в исходниках не видны.

**Approach:** Две явные npm-команды — эмулятор и USB — которые при уже готовом устройстве и установленном debug-APK поднимают Metro, делают `adb reverse`, force-stop + cold start целевого приложения и гарантируют живой Fast Refresh без Expo Go и без автоподъёма AVD.

</frozen-after-approval>

## Implementation Notes

- Решения агента (пользователь их не обязан подтверждать): имена `dev:android:emu` / `dev:android:usb`; старый `dev:android` печатает подсказку и выходит с кодом 1; цель выбирается фильтром serial (`emulator-*` vs всё остальное); если цель не одна — fail с списком `adb devices`; AVD не поднимаем; перед `am start` — `am force-stop`; Metro как сейчас на 8475 + reverse 8081→8475; `expo-dev-client` не добавляем (нужна нативная пересборка).
- Файлы: `package.json` (два скрипта), `scripts/dev-android.mjs` (переписан под `emu|usb`, cold start, явные ошибки adb/unauthorized).
- После Blind Hunter: расширены сообщения об ошибках (полный `adb devices`, stuck/unauthorized), SIGINT/SIGTERM гасит Metro-child, help помечает старый `dev:android` как «больше не угадывает».

## Review Triage Log

- Blind Hunter: fail при >1 device без полного `adb devices` — **medium**, patched (теперь полный список).
- Blind Hunter: help не помечает `dev:android` как отказ от угадывания — **low**, patched (текст help).
- Blind Hunter: Problem в Intent про Expo Go vs реальный корень (stale process) — **false** для кода; frozen Intent не трогаем; cold start закрывает наблюдаемый симптом.
- Blind Hunter: нет AC/test plan в oneshot-спеке — **false** (маршрут oneshot намеренно без этих секций).
- Blind Hunter: не обновлён `environment-notes.md` — **medium**, defer.
- Blind Hunter: убран автоподъём AVD / Pixel_9 в хинте — **false** (намеренно: «устройство уже настроено»); хинт смягчён до «свой AVD».
- Blind Hunter: `usb` включает non-USB adb — **low/medium**, defer (зафиксировано в header/help).
- Blind Hunter: adb без try/catch / sdkRoot — **medium**, patched (понятный fail).
- Blind Hunter: `unauthorized` молча пропадает — **medium**, patched (отдельный stuck-hint).
- Blind Hunter: reverse не чистит старые маппинги — **low**, defer.
- Blind Hunter: чужой Metro на порту — **medium**, defer.
- Blind Hunter: Ctrl+C оставляет Metro-сироту — **medium**, patched (SIGINT/SIGTERM → kill child).
- Blind Hunter: нет проверки shared_prefs/debug_http_host — **defer** (вне scope; покрыто историей `spec-fix-dev-build`).
