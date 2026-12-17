import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Единый cutover 2.0.0 (AD-59): retired note-scoped `/v1`-пути и
 * `notespaces-yjs-v1` не встречаются в продовом коде. Список разрешённых
 * исторических упоминаний — только в комментариях/тестах и перечислен в
 * отчёте; здесь скан кода без комментариев.
 */

const SRC_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function productionFiles(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;

    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (full.endsWith(join('src', 'test'))) continue;
      files.push(...productionFiles(full));
      continue;
    }

    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
    files.push(full);
  }

  return files;
}

function stripComments(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

const FILES = productionFiles(SRC_ROOT);

describe('contract 2.0.0 cutover (S1, AD-59)', () => {
  it('contains no retired note-scoped /v1 path or v1 subprotocol', () => {
    const retired = [
      /\/v1\/notes\b/,
      /\/v1\/sync\b/,
      /\/v1\/occurrences\b/,
      /\/v1\/workspaces\/[^'"`]*\/notes/,
      /notespaces-yjs-v1/,
    ];
    const offenders: string[] = [];

    for (const file of FILES) {
      const code = stripComments(readFileSync(file, 'utf8'));
      if (retired.some((pattern) => pattern.test(code))) {
        offenders.push(relative(SRC_ROOT, file).replaceAll('\\', '/'));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('has no production caller of the removed SYNC-write door', () => {
    const offenders = FILES.filter((file) =>
      /\.sendUpdate\s*\(/.test(stripComments(readFileSync(file, 'utf8'))),
    ).map((file) => relative(SRC_ROOT, file).replaceAll('\\', '/'));

    expect(offenders).toEqual([]);
  });

  it('keeps the v1 API only for note-unrelated endpoints', () => {
    const files = FILES.filter((file) => file.endsWith('endpoints.ts'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      expect(code).not.toMatch(/['"`]\/v1\//);
    }
  });
});
