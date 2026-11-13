/**
 * Детерминизм сборки и свежесть ассета (E4-S1, AC5; AR9).
 *
 * AC5 требует, чтобы два прогона `npm run editor:build` давали байт-в-байт тот
 * же файл, а AR9 — чтобы сборка редактора была частью гейта, а не ручным шагом.
 * Поэтому тест действительно собирает бандл дважды (в отдельные временные файлы,
 * не трогая ассет в репозитории), сравнивает результаты между собой и с
 * закоммиченным ассетом. Расхождение означает либо недетерминированную сборку,
 * либо устаревший ассет — и то и другое должно валить гейт, а не проходить молча.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = join(PROJECT_ROOT, 'scripts', 'build-editor-web.mjs');
const COMMITTED_ASSET = join(PROJECT_ROOT, 'assets', 'editor', 'editor-web.bundle.ts');

const workDir = mkdtempSync(join(tmpdir(), 'editor-web-build-'));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function buildTo(fileName: string): { readonly output: string; readonly source: string } {
  const outPath = join(workDir, fileName);
  const output = execFileSync(process.execPath, [SCRIPT, '--out', outPath], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 180_000,
  });

  return { output, source: readFileSync(outPath, 'utf8') };
}

describe('сборка редактора', () => {
  it(
    'два прогона дают байт-в-байт тот же файл, и он совпадает с закоммиченным ассетом',
    () => {
      const first = buildTo('first.bundle.ts');
      const second = buildTo('second.bundle.ts');

      expect(second.source).toBe(first.source);
      expect(first.source).toBe(readFileSync(COMMITTED_ASSET, 'utf8'));
      expect(first.output).toContain('EDITOR_NETWORK_MARKERS=none');
      expect(first.output).toMatch(/EDITOR_BUNDLE_BYTES=\d+/);
      expect(first.output).toMatch(/EDITOR_BUNDLE_SHA256=[0-9a-f]{64}/);
      expect(first.output).toMatch(/EDITOR_NODE_VERSION=v\d+\.\d+\.\d+/);
    },
    180_000,
  );
});
