import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as configApi from '@/shared/config';
import {
  CONTENT_BUDGET_BYTES,
  CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES,
  CONTENT_MAX_BASE64_CHARS,
  CONTENT_MAX_CONCURRENT,
  CONTENT_MAX_CONCURRENT_HARD_CAP,
  CONTENT_MAX_NOTE_BYTES,
  CONTENT_MAX_REQUESTS_PER_SECOND,
  CONTENT_PREFETCH_AHEAD_SCREENS,
  CONTENT_PREFETCH_MAX_IDS,
  CONTENT_PREFETCH_MIN_SCREEN_ROWS,
  CONTENT_SESSION_BUDGET_BYTES,
  HTTP_BASE_DELAY_MS,
  HTTP_MAX_ATTEMPTS,
  REFRESH_RETRY_WINDOW_MS,
  TITLE_DEBOUNCE_MS,
} from '@/shared/config';

/**
 * Лимиты контента: значения, реэкспорт и отсутствие дублей (AC2).
 *
 * Смысл теста не в переписывании чисел, а в трёх инвариантах:
 * 1. числа соответствуют AD-54/AD-55 (64 MiB, 128 MiB, 12 MiB, 512 KiB);
 * 2. они доступны потребителям через публичный API `shared/config`;
 * 3. в production-коде больше нет литералов этих чисел — иначе смена лимита в
 *    конфиге не меняла бы поведение, а оставляла старую копию в потребителе.
 *
 * Сканируются только production-модули: тесты и сам конфиг исключены — тест
 * имеет право передать своё значение параметром (AC2), а конфиг — объявить его.
 * Сам этот файл в скан не попадает по расширению `*.test.ts`.
 */

const SRC_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Литералы, которые обязаны жить только в `shared/config/content.ts`. */
const DECIMAL_LIMITS = [
  CONTENT_BUDGET_BYTES,
  CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES,
  CONTENT_SESSION_BUDGET_BYTES,
  CONTENT_MAX_NOTE_BYTES,
  CONTENT_MAX_BASE64_CHARS,
] as const;

const FORBIDDEN_LITERALS: readonly (readonly [string, RegExp])[] = [
  ['64 MiB', /64\s*\*\s*1024\s*\*\s*1024/],
  ['128 MiB', /128\s*\*\s*1024\s*\*\s*1024/],
  ['12 MiB', /12\s*\*\s*1024\s*\*\s*1024/],
  ['512 KiB', /512\s*\*\s*1024\b/],
  // Десятичные формы выводятся из констант: сам литерал в этом файле не нужен,
  // иначе тест на дубли стал бы ещё одной копией чисел.
  ...DECIMAL_LIMITS.map(
    (value): readonly [string, RegExp] => [
      `${value} (decimal)`,
      new RegExp(`\\b${value}\\b`),
    ],
  ),
];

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

describe('content limits', () => {
  it('declares the AD-55 device budget', () => {
    expect(CONTENT_BUDGET_BYTES).toBe(64 * 1024 * 1024);
    expect(CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES).toBe(
      128 * 1024 * 1024,
    );
    expect(CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES).toBeGreaterThan(
      CONTENT_BUDGET_BYTES,
    );
  });

  it('declares the AD-54 prefetch limits and the session budget', () => {
    expect(CONTENT_SESSION_BUDGET_BYTES).toBe(12 * 1024 * 1024);
    expect(CONTENT_MAX_NOTE_BYTES).toBe(512 * 1024);
    expect(CONTENT_MAX_CONCURRENT).toBe(2);
    expect(CONTENT_MAX_CONCURRENT_HARD_CAP).toBe(4);
    expect(CONTENT_MAX_REQUESTS_PER_SECOND).toBe(10);
    expect(CONTENT_PREFETCH_AHEAD_SCREENS).toBe(2);
    expect(CONTENT_PREFETCH_MIN_SCREEN_ROWS).toBe(8);
    expect(CONTENT_PREFETCH_MAX_IDS).toBe(64);

    // Потолок окна больше одного экрана: иначе окно схлопнулось бы в видимые
    // строки, и prefetch не опережал бы скролл (E2-S5, AC1).
    expect(CONTENT_PREFETCH_MAX_IDS).toBeGreaterThan(CONTENT_PREFETCH_MIN_SCREEN_ROWS);

    // Бюджет сессии меньше бюджета устройства и не заменяет его (AD-55).
    expect(CONTENT_SESSION_BUDGET_BYTES).toBeLessThan(CONTENT_BUDGET_BYTES);
    expect(CONTENT_MAX_CONCURRENT).toBeLessThanOrEqual(
      CONTENT_MAX_CONCURRENT_HARD_CAP,
    );
  });

  it('derives the base64 ceiling from the document limit', () => {
    // Максимальная base64-длина выводится из предела документа: ceil(bytes / 3) * 4.
    expect(CONTENT_MAX_BASE64_CHARS).toBe(
      Math.ceil(CONTENT_MAX_NOTE_BYTES / 3) * 4,
    );
  });

  it('declares the AD-26, AD-36 and AD-38 timings', () => {
    expect(TITLE_DEBOUNCE_MS).toBe(300);
    expect(REFRESH_RETRY_WINDOW_MS).toBe(30000);
    expect(HTTP_MAX_ATTEMPTS).toBe(3);
    expect(HTTP_BASE_DELAY_MS).toBeGreaterThan(0);
  });

  it('re-exports every limit from the slice public API (AC2)', () => {
    expect(configApi.CONTENT_BUDGET_BYTES).toBe(CONTENT_BUDGET_BYTES);
    expect(configApi.CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES).toBe(
      CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES,
    );
    expect(configApi.CONTENT_SESSION_BUDGET_BYTES).toBe(
      CONTENT_SESSION_BUDGET_BYTES,
    );
    expect(configApi.CONTENT_MAX_NOTE_BYTES).toBe(CONTENT_MAX_NOTE_BYTES);
    expect(configApi.CONTENT_MAX_BASE64_CHARS).toBe(CONTENT_MAX_BASE64_CHARS);
    expect(configApi.CONTENT_MAX_CONCURRENT).toBe(CONTENT_MAX_CONCURRENT);
    expect(configApi.CONTENT_MAX_CONCURRENT_HARD_CAP).toBe(
      CONTENT_MAX_CONCURRENT_HARD_CAP,
    );
    expect(configApi.CONTENT_MAX_REQUESTS_PER_SECOND).toBe(
      CONTENT_MAX_REQUESTS_PER_SECOND,
    );
    expect(configApi.CONTENT_PREFETCH_AHEAD_SCREENS).toBe(
      CONTENT_PREFETCH_AHEAD_SCREENS,
    );
    expect(configApi.CONTENT_PREFETCH_MIN_SCREEN_ROWS).toBe(
      CONTENT_PREFETCH_MIN_SCREEN_ROWS,
    );
    expect(configApi.CONTENT_PREFETCH_MAX_IDS).toBe(CONTENT_PREFETCH_MAX_IDS);
    expect(configApi.TITLE_DEBOUNCE_MS).toBe(TITLE_DEBOUNCE_MS);
    expect(configApi.REFRESH_RETRY_WINDOW_MS).toBe(REFRESH_RETRY_WINDOW_MS);
    expect(configApi.HTTP_MAX_ATTEMPTS).toBe(HTTP_MAX_ATTEMPTS);
    expect(configApi.HTTP_BASE_DELAY_MS).toBe(HTTP_BASE_DELAY_MS);
  });

  it('keeps the limit literals out of consumer code (AC2)', () => {
    const files = collectSourceFiles(SRC_ROOT).filter(
      (path) =>
        !path.endsWith(join('config', 'content.ts')) &&
        // AD-42/AD-5: `src/protocol/limits.ts` — владелец контрактных лимитов
        // `notespaces-yjs-v1` (`maxEncodedDocumentBytes` = `snapshotChunkBytes` =
        // 524288 из asyncapi), а не потребитель content-конфига. Исключение
        // точечное — ровно этот файл; сканирование остального `src/protocol`
        // и правило `local/pages-no-shared-lib` не ослабляются.
        !path.endsWith(join('protocol', 'limits.ts')),
    );

    expect(files.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      for (const [label, pattern] of FORBIDDEN_LITERALS) {
        if (pattern.test(text)) {
          offenders.push(`${path}: ${label}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
