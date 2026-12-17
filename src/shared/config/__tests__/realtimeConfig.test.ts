import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as configApi from '@/shared/config';
import {
  API_ORIGIN,
  API_V2_ORIGIN,
  PROTOCOL_LIMITS,
  REALTIME_CLOCK_SKEW_MS,
  REALTIME_ORIGIN,
  REALTIME_SUBPROTOCOL,
  REALTIME_TICKET_ALPHABET,
  REALTIME_TICKET_LENGTH,
  REALTIME_TICKET_MAX_AGE_MS,
  REALTIME_TICKET_PATTERN,
  SUB_PROTOCOL,
} from '@/shared/config';

/**
 * Realtime-конфиг: значения, реэкспорт и отсутствие дублей (E3-S2, AC7).
 *
 * Тест держит три инварианта:
 * 1. числа и паттерн соответствуют контракту `RealtimeTicket` и AD-6;
 * 2. они доступны потребителям через публичный API `shared/config`;
 * 3. в production-коде нет ни литерала `notespaces-yjs-v1`, ни `43`/`60000` в
 *    роли этих значений — иначе смена контракта в конфиге не меняла бы
 *    поведение, а оставляла старую копию в потребителе.
 *
 * Сканируются только production-модули: тест имеет право передать своё значение
 * параметром, а конфиг — объявить его.
 */

const SRC_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Ожидаемые пути: `src/protocol` владеет сабпротоколом, `src/test` — тестовые стенды. */
const PROTOCOL_DIR = join(SRC_ROOT, 'protocol');
const TEST_SUPPORT_DIR = join(SRC_ROOT, 'test');

/** Строка-значение длины тикета и возраста: только присваивание, а не проза в комментарии. */
const TICKET_LENGTH_ASSIGNMENT = /(?:=|:|\?\?)\s*43\b/;
const TICKET_AGE_ASSIGNMENT = /(?:=|:|\?\?)\s*60000\b/;
const SUBPROTOCOL_LITERAL = 'notespaces-yjs-v2';

function collectSourceFiles(directory: string): string[] {
  const collected: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      collected.push(...collectSourceFiles(path));
      continue;
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
    collected.push(path);
  }

  return collected;
}

function relative(path: string): string {
  return path.slice(SRC_ROOT.length).replaceAll('\\', '/');
}

const PRODUCTION_FILES = collectSourceFiles(SRC_ROOT);

describe('realtime ticket config (AC7)', () => {
  it('declares the contract ticket length, pattern, age and clock skew', () => {
    expect(REALTIME_TICKET_LENGTH).toBe(43);
    expect(REALTIME_TICKET_MAX_AGE_MS).toBe(60000);
    expect(REALTIME_CLOCK_SKEW_MS).toBe(5000);

    const ticket = 'A'.repeat(REALTIME_TICKET_LENGTH);
    expect(REALTIME_TICKET_PATTERN.test(ticket)).toBe(true);
    expect(REALTIME_TICKET_PATTERN.test(ticket.slice(1))).toBe(false);
    expect(REALTIME_TICKET_PATTERN.test(`${ticket}A`)).toBe(false);

    // Паттерн выводится из длины: вторая копия «43» не завелась бы в регулярке.
    expect(REALTIME_TICKET_PATTERN.source).toContain(`{${REALTIME_TICKET_LENGTH}}`);
    expect(REALTIME_TICKET_PATTERN.source).toContain(REALTIME_TICKET_ALPHABET);
    expect(REALTIME_TICKET_PATTERN.flags).toBe('');

    // `$` в JavaScript совпадает и перед завершающим переводом строки, поэтому
    // паттерн проверяет конец входа, а не «конец строки с допуском».
    expect(REALTIME_TICKET_PATTERN.test(`${ticket}\n`)).toBe(false);
    expect(REALTIME_TICKET_PATTERN.test(`${ticket.slice(0, -1)}\n`)).toBe(false);
  });

  it('declares the protocol once and re-exports it from the slice', () => {
    expect(REALTIME_SUBPROTOCOL).toBe(SUB_PROTOCOL);
    expect(REALTIME_SUBPROTOCOL).toBe(SUBPROTOCOL_LITERAL);
    expect(configApi.REALTIME_SUBPROTOCOL).toBe(REALTIME_SUBPROTOCOL);
    expect(configApi.SUB_PROTOCOL).toBe(SUB_PROTOCOL);
    expect(configApi.PROTOCOL_LIMITS).toBe(PROTOCOL_LIMITS);
  });

  it('re-exports every realtime constant from the slice public API (AC7)', () => {
    expect(configApi.REALTIME_TICKET_LENGTH).toBe(REALTIME_TICKET_LENGTH);
    expect(configApi.REALTIME_TICKET_PATTERN).toBe(REALTIME_TICKET_PATTERN);
    expect(configApi.REALTIME_TICKET_MAX_AGE_MS).toBe(REALTIME_TICKET_MAX_AGE_MS);
    expect(configApi.REALTIME_CLOCK_SKEW_MS).toBe(REALTIME_CLOCK_SKEW_MS);
    expect(configApi.REALTIME_ORIGIN).toBe(REALTIME_ORIGIN);
  });

  it('pins the staging realtime origin as a build-time literal (AD-45, AD-59)', () => {
    expect(REALTIME_ORIGIN).toBe(
      'wss://notespaces-backend-staging.afanasienka.workers.dev/v2/realtime',
    );
    expect(REALTIME_ORIGIN.startsWith('wss://')).toBe(true);
    expect(new URL(REALTIME_ORIGIN).pathname).toBe('/v2/realtime');
    // Тот же хост, что у REST: среда одна, и realtime не отдельный стенд.
    expect(new URL(REALTIME_ORIGIN).host).toBe(new URL(API_ORIGIN).host);
    expect(new URL(REALTIME_ORIGIN).host).toBe(new URL(API_V2_ORIGIN).host);
    expect(API_V2_ORIGIN.endsWith('/v2')).toBe(true);
  });

  it('keeps the subprotocol literal inside src/protocol and src/test (AC10)', () => {
    const offenders = PRODUCTION_FILES.filter(
      (path) =>
        !path.startsWith(PROTOCOL_DIR) &&
        !path.startsWith(TEST_SUPPORT_DIR) &&
        readFileSync(path, 'utf8').includes(SUBPROTOCOL_LITERAL),
    ).map(relative);

    expect(offenders).toEqual([]);
  });

  it('keeps the 43 and 60000 value literals inside config/realtime.ts (AC7)', () => {
    const offenders: string[] = [];

    for (const path of PRODUCTION_FILES) {
      const name = relative(path);
      if (name === 'shared/config/realtime.ts') continue;

      const text = readFileSync(path, 'utf8');
      if (TICKET_LENGTH_ASSIGNMENT.test(text)) offenders.push(`${name}: 43`);
      if (TICKET_AGE_ASSIGNMENT.test(text)) offenders.push(`${name}: 60000`);
    }

    expect(offenders).toEqual([]);
  });

  it('proves the scan looks at real files and would catch a duplicate', () => {
    const configPath = join(SRC_ROOT, 'shared', 'config', 'realtime.ts');
    const configText = readFileSync(configPath, 'utf8');

    expect(PRODUCTION_FILES.length).toBeGreaterThan(50);
    expect(configText).toMatch(TICKET_LENGTH_ASSIGNMENT);
    expect(configText).toMatch(TICKET_AGE_ASSIGNMENT);
    // Контроль: тот же литерал в «потребительской» форме сканер ловит.
    expect('const TICKET_LENGTH = 43;').toMatch(TICKET_LENGTH_ASSIGNMENT);
    expect('const MAX_AGE_MS = 60000;').toMatch(TICKET_AGE_ASSIGNMENT);
  });
});
