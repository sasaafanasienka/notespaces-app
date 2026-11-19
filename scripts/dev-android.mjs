#!/usr/bin/env node
/**
 * Один шаг локальной разработки: эмулятор (если надо) + Metro + adb reverse +
 * запуск приложения.
 *
 *   npm run dev:android
 *
 * Что делает:
 * 1. если нет device в `adb` — поднимает AVD (`ANDROID_AVD`, по умолчанию
 *    `Pixel_9`) и ждёт boot;
 * 2. выбирает устройство (`ANDROID_SERIAL` или то, где уже стоит debug APK);
 * 3. если Metro уже слушает порт — не поднимает второй, иначе `expo start`;
 * 4. `adb reverse` + `am start` установленного debug-приложения.
 *
 * Чего НЕ делает: не собирает и не устанавливает APK. Для первой сборки или
 * после нативной зависимости — `npx expo run:android --device <serial>`.
 *
 * Порты. На этой машине 8081 попадает в зарезервированный Windows диапазон,
 * поэтому по умолчанию 8475; переопределяется `EXPO_PORT`. `EXPO_CLEAR=1`
 * очищает кэш Metro (нужно после установки пакетов — Metro не следит за
 * `node_modules`).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_ID = 'com.sasaafanasienka.notespacesapp';
const ACTIVITY = `${APP_ID}/.MainActivity`;
const PORT = process.env.EXPO_PORT ?? '8475';
const CLEAR = process.env.EXPO_CLEAR === '1';
const AVD = process.env.ANDROID_AVD ?? 'Pixel_9';
const BOOT_TIMEOUT_MS = 180_000;

const sdkRoot =
  process.env.ANDROID_HOME
  ?? process.env.ANDROID_SDK_ROOT
  ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');

const adb =
  [join(sdkRoot, 'platform-tools', 'adb.exe'), 'adb'].find(
    (candidate) => candidate === 'adb' || existsSync(candidate),
  ) ?? 'adb';

const emulatorBin =
  [
    join(sdkRoot, 'emulator', 'emulator.exe'),
    join(sdkRoot, 'emulator', 'emulator'),
    'emulator',
  ].find((candidate) => candidate === 'emulator' || existsSync(candidate))
  ?? 'emulator';

const adbRun = (args, options = {}) =>
  execFileSync(adb, args, { encoding: 'utf8', ...options }).trim();

/** Строки вывода adb: на Windows приходят с `\r`, поэтому режем оба перевода. */
const adbLines = (text) => text.split(/\r?\n/).map((line) => line.trim());

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const listDevices = () =>
  adbLines(adbRun(['devices']))
    .slice(1)
    .map((line) => line.split('\t'))
    .filter(([, state]) => state === 'device')
    .map(([serial]) => serial);

const isInstalled = (target) =>
  adbLines(adbRun(['-s', target, 'shell', 'pm', 'list', 'packages'])).includes(
    `package:${APP_ID}`,
  );

const waitForBoot = async (timeoutMs) => {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const serials = listDevices();
      if (serials.length > 0) {
        const boot = adbRun(['-s', serials[0], 'shell', 'getprop', 'sys.boot_completed']);
        if (boot.trim() === '1') return serials[0];
      }
    } catch {
      // adb ещё не готов — крутим дальше
    }
    await sleep(2000);
  }

  return undefined;
};

const ensureDevice = async () => {
  let devices = listDevices();
  if (devices.length > 0) return devices;

  if (!existsSync(emulatorBin) && emulatorBin !== 'emulator') {
    console.error(
      `Эмулятор не найден (${emulatorBin}).\n`
        + 'Поставь Android SDK Emulator или задай ANDROID_HOME.',
    );
    process.exit(1);
  }

  console.log(`Нет device — поднимаю AVD ${AVD}…`);
  const child = spawn(
    emulatorBin,
    ['-avd', AVD, '-netdelay', 'none', '-netspeed', 'full'],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  child.unref();

  const booted = await waitForBoot(BOOT_TIMEOUT_MS);
  if (booted === undefined) {
    console.error(
      `AVD ${AVD} не загрузился за ${BOOT_TIMEOUT_MS / 1000}с.\n`
        + 'Проверь Android Studio → Device Manager или `emulator -list-avds`.',
    );
    process.exit(1);
  }

  console.log(`Эмулятор готов (${booted}).`);
  return listDevices();
};

const devices = await ensureDevice();

// Приоритет — устройство, где debug-сборка уже стоит: эмулятор может быть
// подключён, но пуст, и тогда `adb shell am start` просто некуда идти.
const withApp = devices.filter(isInstalled);
const serial = process.env.ANDROID_SERIAL ?? withApp[0] ?? devices[0];

if (serial === undefined) {
  console.error(
    'Нет подключённого устройства.\n'
      + `Эмулятор: emulator -avd ${AVD}\n`
      + 'Телефон: включи отладку по USB и проверь `adb devices`.',
  );
  process.exit(1);
}

const metroUp = async () => {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/status`);
    return (await response.text()).includes('running');
  } catch {
    return false;
  }
};

const waitForMetro = async (timeoutMs) => {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (await metroUp()) return true;
    await sleep(500);
  }

  return false;
};

const installed = () => isInstalled(serial);

const forwardAndLaunch = () => {
  // Debug APK после `expo run:android` по умолчанию лезет на 8081; Metro у нас
  // на PORT (часто 8475 из‑за Windows reserved). Проброс 8081→PORT обязателен.
  adbRun(['-s', serial, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
  if (PORT !== '8081') {
    adbRun(['-s', serial, 'reverse', 'tcp:8081', `tcp:${PORT}`]);
  }
  console.log(`adb reverse tcp:${PORT} (+8081) — ok (${serial})`);

  if (!installed()) {
    console.error(
      `\nПриложение ${APP_ID} не установлено на ${serial}.\n`
        + `Собери и поставь один раз: npx expo run:android --device ${serial}`,
    );
    process.exit(1);
  }

  adbRun(['-s', serial, 'shell', 'am', 'start', '-n', ACTIVITY]);
  console.log('Приложение запущено. Дальше правки в .tsx прилетают по Fast Refresh.');
};

if (await metroUp()) {
  console.log(`Metro уже работает на ${PORT}.`);
  forwardAndLaunch();
  process.exit(0);
}

const expoArgs = ['expo', 'start', '--port', PORT, '--localhost', ...(CLEAR ? ['--clear'] : [])];
const metro = spawn('npx', expoArgs, { stdio: 'inherit', shell: true });

metro.on('exit', (code) => process.exit(code ?? 0));

if (!(await waitForMetro(90_000))) {
  console.error('Metro не поднялся за 90 секунд — смотри вывод выше.');
  process.exit(1);
}

forwardAndLaunch();
