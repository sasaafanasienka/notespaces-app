#!/usr/bin/env node
/**
 * Локальный Android-дев: Metro + adb reverse + cold start debug-APK.
 *
 *   npm run dev:android:emu   — только эмулятор (`emulator-*`)
 *   npm run dev:android:usb   — всё, что не `emulator-*` (USB; также
 *                               `adb connect`/Wi‑Fi, если так подключено)
 *
 * Предпосылки (скрипт их не делает):
 * - целевое устройство уже в `adb devices` (AVD не поднимаем);
 * - debug-APK уже установлен (`npx expo run:android --device <serial> --port 8475`
 *   после нативных зависимостей).
 *
 * Порты. 8081 на этой машине в reserved-диапазоне Windows → Metro по умолчанию
 * 8475 (`EXPO_PORT`). Debug-APK всё равно ходит на localhost:8081, поэтому
 * всегда `adb reverse tcp:8081 tcp:$PORT`. `EXPO_CLEAR=1` — сброс кэша Metro.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_ID = 'com.sasaafanasienka.notespacesapp';
const ACTIVITY = `${APP_ID}/.MainActivity`;
const PORT = process.env.EXPO_PORT ?? '8475';
const CLEAR = process.env.EXPO_CLEAR === '1';

const TARGETS = new Set(['emu', 'usb']);
const target = (process.argv[2] ?? '').trim().toLowerCase();

if (!TARGETS.has(target)) {
  console.error(
    '`dev:android` больше не угадывает устройство — выбери цель:\n'
      + '  npm run dev:android:emu   # serial emulator-*\n'
      + '  npm run dev:android:usb   # не emulator-* (USB / adb connect)\n'
      + 'Опционально: ANDROID_SERIAL=<serial> EXPO_PORT=8475 EXPO_CLEAR=1',
  );
  process.exit(1);
}

const sdkRoot =
  process.env.ANDROID_HOME
  ?? process.env.ANDROID_SDK_ROOT
  ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');

const adb =
  [join(sdkRoot, 'platform-tools', 'adb.exe'), 'adb'].find(
    (candidate) => candidate === 'adb' || existsSync(candidate),
  ) ?? 'adb';

const adbRun = (args, options = {}) => {
  try {
    return execFileSync(adb, args, { encoding: 'utf8', ...options }).trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(
      `adb ${args.join(' ')} упал.\n`
        + `adb=${adb}\n`
        + `ANDROID_HOME/SDK: ${sdkRoot}\n`
        + detail,
    );
    process.exit(1);
  }
};

/** Строки вывода adb: на Windows приходят с `\r`, поэтому режем оба перевода. */
const adbLines = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Все строки `adb devices` после заголовка: [{ serial, state }]. */
const listDeviceRows = () =>
  adbLines(adbRun(['devices']))
    .slice(1)
    .map((line) => {
      const [serial, state = ''] = line.split(/\s+/);
      return { serial, state };
    })
    .filter((row) => row.serial);

const formatDeviceRows = (rows) =>
  rows.length
    ? rows.map((row) => `${row.serial}\t${row.state}`).join('\n')
    : '(пусто)';

const isEmulator = (serial) => serial.startsWith('emulator-');

const isInstalled = (serial) =>
  adbLines(adbRun(['-s', serial, 'shell', 'pm', 'list', 'packages'])).includes(
    `package:${APP_ID}`,
  );

const pickSerial = () => {
  const rows = listDeviceRows();
  const ready = rows.filter((row) => row.state === 'device').map((row) => row.serial);
  const matching = ready.filter((serial) =>
    target === 'emu' ? isEmulator(serial) : !isEmulator(serial),
  );
  const stuck = rows.filter((row) => row.state !== 'device');

  const wanted = process.env.ANDROID_SERIAL;
  if (wanted) {
    if (!matching.includes(wanted)) {
      console.error(
        `ANDROID_SERIAL=${wanted} не подходит под цель «${target}».\n`
          + `Подходящие (state=device): ${matching.length ? matching.join(', ') : '(нет)'}\n`
          + `adb devices:\n${formatDeviceRows(rows)}`,
      );
      process.exit(1);
    }
    return wanted;
  }

  if (matching.length === 0) {
    const hint =
      target === 'emu'
        ? 'Запусти свой AVD и дождись boot, потом снова npm run dev:android:emu.'
        : 'Подключи телефон USB с отладкой (или adb connect), подтверди RSA.';
    const stuckHint = stuck.length
      ? `\nНе в state=device (часто unauthorized → подтверди отладку на экране):\n${formatDeviceRows(stuck)}`
      : '';
    console.error(
      `Нет устройства для цели «${target}».\n`
        + `adb devices:\n${formatDeviceRows(rows)}`
        + stuckHint
        + `\n${hint}`,
    );
    process.exit(1);
  }

  if (matching.length > 1) {
    console.error(
      `Для «${target}» несколько устройств: ${matching.join(', ')}\n`
        + `adb devices:\n${formatDeviceRows(rows)}\n`
        + `Задай одно: ANDROID_SERIAL=<serial> npm run dev:android:${target}`,
    );
    process.exit(1);
  }

  return matching[0];
};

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

const forwardAndLaunch = (serial) => {
  // Debug APK после `expo run:android` по умолчанию лезет на 8081; Metro у нас
  // на PORT (часто 8475). Проброс 8081→PORT обязателен.
  adbRun(['-s', serial, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
  if (PORT !== '8081') {
    adbRun(['-s', serial, 'reverse', 'tcp:8081', `tcp:${PORT}`]);
  }
  console.log(
    `adb reverse tcp:${PORT}`
      + (PORT !== '8081' ? ' + tcp:8081→PORT' : '')
      + ` — ok (${serial})`,
  );

  if (!isInstalled(serial)) {
    console.error(
      `\n${APP_ID} не установлен на ${serial}.\n`
        + `Один раз: npx expo run:android --device ${serial} --port ${PORT}`,
    );
    process.exit(1);
  }

  // Без force-stop `am start` только поднимает старый task — JS остаётся
  // от прошлого бандла, Fast Refresh молчит, правки «не видны».
  adbRun(['-s', serial, 'shell', 'am', 'force-stop', APP_ID]);
  adbRun(['-s', serial, 'shell', 'am', 'start', '-n', ACTIVITY]);
  console.log(
    `Cold start ${APP_ID} на ${serial}. Правки в .tsx — через Fast Refresh.`,
  );
};

const serial = pickSerial();
console.log(`Цель «${target}» → ${serial}`);

if (await metroUp()) {
  console.log(`Metro уже на ${PORT}.`);
  forwardAndLaunch(serial);
  process.exit(0);
}

const expoArgs = [
  'expo',
  'start',
  '--port',
  PORT,
  '--localhost',
  ...(CLEAR ? ['--clear'] : []),
];
const metro = spawn('npx', expoArgs, { stdio: 'inherit', shell: true });

const killMetro = () => {
  if (metro.killed) return;
  metro.kill('SIGTERM');
};

process.on('SIGINT', () => {
  killMetro();
  process.exit(130);
});
process.on('SIGTERM', () => {
  killMetro();
  process.exit(143);
});

metro.on('exit', (code) => process.exit(code ?? 0));

if (!(await waitForMetro(90_000))) {
  console.error('Metro не поднялся за 90 секунд — смотри вывод выше.');
  killMetro();
  process.exit(1);
}

forwardAndLaunch(serial);
