---
title: 'Починить сборку и запуск dev-приложения после expo-blur'
type: 'bugfix'
created: '2026-11-19'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** После добавления `expo-blur`/`BlurTargetView` рабочее дерево не проходит `tsc`: ref-типы объявлены как `View`, хотя `expo-blur` ждёт `ComponentRef<typeof View>`. Установленный на эмулятор debug-APK собран до появления `expo-blur` и без dev-порта 8475, поэтому приложение показывает «Unable to load script» вместо загрузки бандла.

**Approach:** Починить типы ref в `AppBlurTarget` и `AppTabBar` по публичному API `expo-blur`, пересобрать и установить debug-APK с автолинковкой `expo-blur` и dev-сервером на 8475, запустить свежий Metro и убедиться, что приложение грузится без красного экрана.

</frozen-after-approval>

## Implementation Notes

- Причина `tsc`: контекст и `useRef` в `src/shared/ui/blur-target/AppBlurTarget.tsx` были типизированы как `RefObject<View | null>`. `expo-blur` объявляет `blurTarget?: RefObject<ComponentRef<typeof View> | null>` и `BlurTargetViewProps.ref?: Ref<ComponentRef<typeof View>>`. Заменено на `ComponentRef<typeof View>`; `AppTabBar` получает уже правильный тип через `useAppBlurTarget`, отдельная правка там не понадобилась.
- `expo-blur@58.0.6` уже был в `package.json`/lock и в `node_modules`, но установленный debug-APK его не содержал: модуль появился после прошлой нативной сборки. Пересобрано `npx expo run:android --device emulator-5554 --port 8475` — Gradle автолинковал `expo-blur` (`- [📦] expo-blur (58.0.6)` в конфигурации), APK установлен.
- Metro на 8475 был подвешен (`/status` не отвечал, процесс `expo start --port 8475 --localhost`); убит, поднят заново в составе `expo run:android`. `adb reverse` содержит и `8475→8475`, и `8081→8475`.
- Проверка на устройстве: приложение прошло BrandSplash и открыло список заметок с новым floating-баром; красного экрана «Unable to load script» нет.
- В рабочем дереве остаются изменения другого агента (floating bar, `expo-blur`, `dev-android`), которые и были источником поломки; работа выполнена поверх них по решению пользователя.

## Review Triage Log

- `AppTabBarHost.tsx:33` — устаревший комментарий про непрозрачный бар. `low`, defer: пользователь не видит, правка комментария не входит в починку сборки.
- `AppTabBar.tsx:177` — `className="border border-border"` на стороннем `BlurView` не превращается в стиль без `withUniwind`. `medium`, defer: рамка не рисуется, но это работа по floating-бару, не по сборке.
- `AppTabBar.tsx:166-178`, `_layout.tsx:188` — сырые `intensity=55`, `borderRadius: 16`, `flex`, `overflow` в виджете/приложении вопреки AD-52. `medium`, defer: архитектурная правка чужого изменения.
- `tint="systemUltraThinMaterialLight"` — светлый материал в тёмной теме. `medium`, defer.
- Нет fallback и перерисовки при `blurTarget=null` / API < 31. `medium`, defer.
- `expo-blur` протёк в `shared/ui` и виджет; срез не даёт готовой поверхности. `medium`, defer.
- Три политики отсутствия провайдера (throw / undefined / no-op). `low`, defer.
- `AppBlurTargetProps` без `className`/`testID`. `low`, defer.
- Нет тестов на blur-бар. `medium`, defer.
- `aspect-square` вместо `h-14 w-14` у «+». `medium`, defer.
- Лишний `View flex-1` вокруг `AppBlurTarget`. `low`, defer.
- Спека была неполной — исправлено этим обновлением (Implementation Notes + Triage Log, status done).
- Frozen Intent не покрывает чужие изменения в дереве. `low`, defer: они не входили в задачу «починить сборку».
- `dev-android.mjs`: флаги эмулятора не совпадают с проверенными в `environment-notes.md`. `medium`, defer.
- `sdkRoot` fallback на путь с пробелом вместо `C:\AndroidSdk`. `medium`, defer.
- Мёртвая ветка «эмулятор не найден», нет `error`-листенера у `spawn`. `medium`, defer.
- `waitForBoot` выбрасывает подтверждённый serial и берёт новый список. `medium`, defer.
- Лог `adb reverse ... (+8081)` врёт при `PORT=8081`; старые маппинги не чистятся. `low`, defer.
- `expo-blur` с `~` среди точных пинов; пакета нет в PRD/эпиках; остался `expo-glass-effect`. `low`, defer.
- Заголовок `dev-android` противоречит новому шагу с AVD. `low`, defer.

## Verification

- `npx tsc --noEmit` — 0 ошибок.
- `npx oxlint` — 0 warnings/errors.
- `npx vitest run` — 244 файла / 3314 тестов.
- `npm run ci` — 0.
- `npx expo run:android --device emulator-5554 --port 8475` — BUILD SUCCESSFUL, APK установлен, `expo-blur` в автолинковке.
- На эмуляторе: BrandSplash → список заметок, без «Unable to load script».
