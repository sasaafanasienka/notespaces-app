import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as configApi from '@/shared/config';
import {
  REALTIME_BACKOFF_INITIAL_MS,
  REALTIME_BACKOFF_MAX_MS,
  REALTIME_PING_INTERVAL_MS,
  REALTIME_PING_PAYLOAD_BYTES,
  REALTIME_PING_TIMEOUT_MS,
} from '@/shared/config';

/**
 * Границы realtime-движка (AC11) и конфиг (AC4, AC7).
 *
 * Три инварианта, которые нельзя доказать поведением:
 * 1. `src/shared/lib/realtime/**` не импортирует контентный слой и хранилище —
 *    порты приходят аргументами (AD-27, AD-41);
 * 2. `new WebSocket` есть только в этом срезе (grep-AC стори);
 * 3. числа `PING`/backoff живут только в `shared/config/realtime.ts`, а не
 *    дублируются литералами в потребителе.
 *
 * Сканируются production-файлы: тесты имеют право на свои значения, конфиг — на
 * объявление.
 */

const SRC_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const REALTIME_ROOT = join(SRC_ROOT, 'shared', 'lib', 'realtime');

function collectSourceFiles(directory: string, options: { skipTests?: boolean } = {}): string[] {
  const collected: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      if (options.skipTests === true && entry.name === '__tests__') continue;
      collected.push(...collectSourceFiles(path, options));
      continue;
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
    if (options.skipTests === true) {
      if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
    }
    collected.push(path);
  }

  return collected;
}

function relative(path: string): string {
  return path.slice(SRC_ROOT.length).replaceAll('\\', '/');
}

/** Убирает строчные и блочные комментарии: числа в прозе — не значения. */
function stripComments(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

const REALTIME_PRODUCTION_FILES = collectSourceFiles(REALTIME_ROOT, { skipTests: true });
const ALL_SOURCE_FILES = collectSourceFiles(SRC_ROOT);

describe('realtime boundaries (AC11)', () => {
  it('scans a non-trivial set of realtime production files', () => {
    expect(REALTIME_PRODUCTION_FILES.length).toBeGreaterThanOrEqual(10);
    expect(ALL_SOURCE_FILES.length).toBeGreaterThan(100);
  });

  it('never imports the content layer or the storage layer', () => {
    const offenders: string[] = [];

    for (const path of REALTIME_PRODUCTION_FILES) {
      const text = readFileSync(path, 'utf8');
      if (/shared\/lib\/(content|storage)/.test(text)) offenders.push(relative(path));
    }

    expect(offenders).toEqual([]);
  });

  it('never imports react, react-native or expo', () => {
    const offenders: string[] = [];

    for (const path of REALTIME_PRODUCTION_FILES) {
      const text = readFileSync(path, 'utf8');
      if (/(?:from|require\()\s*['"](?:react|react-native|expo[^'"]*)['"]/.test(text)) {
        offenders.push(relative(path));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('creates WebSocket only in the realtime slice (plus test doubles)', () => {
    const offenders: string[] = [];

    for (const path of ALL_SOURCE_FILES) {
      const text = readFileSync(path, 'utf8');
      if (!/new\s+WebSocket\(/.test(text)) continue;

      const name = relative(path);
      // Срез, его тесты, тестовые двойники (`src/test`) и их собственные тесты.
      if (name.startsWith('shared/lib/realtime/')) continue;
      if (name.startsWith('test/')) continue;
      if (name.endsWith('.test.ts') || name.endsWith('.test.tsx')) continue;
      offenders.push(name);
    }

    expect(offenders).toEqual([]);
  });

  it('does not log frames, tickets or content from the realtime slice', () => {
    const offenders: string[] = [];

    for (const path of REALTIME_PRODUCTION_FILES) {
      const text = readFileSync(path, 'utf8');
      if (/console\.(?:log|info|warn|error|debug|trace)/.test(text)) offenders.push(relative(path));
    }

    expect(offenders).toEqual([]);
  });

  it('keeps the ping and backoff numbers inside shared/config/realtime.ts', () => {
    const offenders: string[] = [];

    for (const path of REALTIME_PRODUCTION_FILES) {
      // Комментарии объясняют числа (и имеют на это право) — сканируется код.
      const text = stripComments(readFileSync(path, 'utf8'));
      for (const literal of [25000, 10000, 30000]) {
        // Значение в роли значения, а не «25000» внутри другого числа.
        const assignment = new RegExp(`(?:=|:|\\?\\?)\\s*${String(literal)}\\b`);
        if (assignment.test(text)) offenders.push(`${relative(path)}: ${String(literal)}`);
      }
      // База 250 мс: `= 250`, `: 250`, `?? 250` — но не `2500` и не `PVS-250`.
      if (/(?:=|:|\?\?)\s*250\b/.test(text)) offenders.push(`${relative(path)}: 250`);
    }

    expect(offenders).toEqual([]);
  });
});

describe('realtime config (AC4, AC7)', () => {
  it('declares the client-side ping interval, timeout and payload size', () => {
    expect(REALTIME_PING_INTERVAL_MS).toBe(25000);
    expect(REALTIME_PING_TIMEOUT_MS).toBe(10000);
    expect(REALTIME_PING_PAYLOAD_BYTES).toBe(8);
    // Таймаут заметно меньше интервала: иначе каждый PING считался бы потерянным.
    expect(REALTIME_PING_TIMEOUT_MS).toBeLessThan(REALTIME_PING_INTERVAL_MS);
  });

  it('declares the contract backoff window', () => {
    expect(REALTIME_BACKOFF_INITIAL_MS).toBe(250);
    expect(REALTIME_BACKOFF_MAX_MS).toBe(30000);
    expect(REALTIME_BACKOFF_MAX_MS).toBeGreaterThan(REALTIME_BACKOFF_INITIAL_MS);
  });

  it('re-exports every realtime constant from the config slice', () => {
    expect(configApi.REALTIME_PING_INTERVAL_MS).toBe(REALTIME_PING_INTERVAL_MS);
    expect(configApi.REALTIME_PING_TIMEOUT_MS).toBe(REALTIME_PING_TIMEOUT_MS);
    expect(configApi.REALTIME_PING_PAYLOAD_BYTES).toBe(REALTIME_PING_PAYLOAD_BYTES);
    expect(configApi.REALTIME_BACKOFF_INITIAL_MS).toBe(REALTIME_BACKOFF_INITIAL_MS);
    expect(configApi.REALTIME_BACKOFF_MAX_MS).toBe(REALTIME_BACKOFF_MAX_MS);
  });

  it('proves the scan would catch a duplicate', () => {
    expect(/(?:=|:|\?\?)\s*25000\b/.test('const PING_INTERVAL_MS = 25000;')).toBe(true);
    expect(/(?:=|:|\?\?)\s*250\b/.test('const BASE_MS = 250;')).toBe(true);
    // Соседние числа не ловятся: сканер ищет значение, а не подстроку.
    expect(/(?:=|:|\?\?)\s*250\b/.test('const X = 2500;')).toBe(false);
  });
});
