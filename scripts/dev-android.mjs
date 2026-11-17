#!/usr/bin/env node
/**
 * Один шаг локальной разработки: Metro + adb reverse + запуск приложения.
 *
 * Зачем скрипт. «Ежедневный» цикл состоит из трёх команд, и две из них легко
 * забыть: без `adb reverse` приложение висит на сплэше, без запуска Activity —
 * показывает старое состояние. Здесь это одна команда:
 *
 *   npm run dev:android
 *
 * Что делает:
 * 1. находит подключённое устройство (эмулятор или телефон; `ANDROID_SERIAL`
 *    выбирает явно);
 * 2. если Metro уже слушает порт — не поднимает второй, иначе запускает
 *    `expo start`;
 * 3. пробрасывает порт Metro на устройство (`adb reverse`);
 * 4. запускает установленное debug-приложение.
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

const adb =
  [
    join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    'adb',
  ].find((candidate) => candidate === 'adb' || existsSync(candidate)) ?? 'adb';

const adbRun = (args, options = {}) =>
  execFileSync(adb, args, { encoding: 'utf8', ...options }).trim();

/** Строки вывода adb: на Windows приходят с `\r`, поэтому режем оба перевода. */
const adbLines = (text) => text.split(/\r?\n/).map((line) => line.trim());

const devices = adbLines(adbRun(['devices']))
  .slice(1)
  .map((line) => line.split('\t'))
  .filter(([, state]) => state === 'device')
  .map(([serial]) => serial);

const isInstalled = (target) =>
  adbLines(adbRun(['-s', target, 'shell', 'pm', 'list', 'packages'])).includes(
    `package:${APP_ID}`,
  );

// Приоритет — устройство, где debug-сборка уже стоит: эмулятор может быть
// подключён, но пуст, и тогда `adb shell am start` просто некуда идти.
const withApp = devices.filter(isInstalled);
const serial = process.env.ANDROID_SERIAL ?? withApp[0] ?? devices[0];

if (serial === undefined) {
  console.error(
    'Нет подключённого устройства.\n'
      + 'Эмулятор: emulator -avd Pixel_9\n'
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
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return false;
};

const installed = () => isInstalled(serial);

const forwardAndLaunch = () => {
  adbRun(['-s', serial, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
  console.log(`adb reverse tcp:${PORT} tcp:${PORT} — ok (${serial})`);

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
