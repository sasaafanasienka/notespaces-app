/**
 * Границы Epic 11 (E11-S8, AC2/AC7; AD-30, AD-39, AD-50, AD-59).
 *
 * Статически доказывается то, что нельзя доказать рендером/сетью:
 * - retired v1 note-пути и субпротокол `notespaces-yjs-v1` не используются в
 *   продуктовом коде;
 * - peer/awareness-политика отсутствует (только протокольный кодек);
 * - новые COPY/testID офлайн-черновика/копии есть и страница их использует;
 * - миграция 0010 и офлайн-модули существуют, второй контентный склад не введён
 *   (байты — в yjs_snapshot/yjs_updates, `note_drafts` — метаданные);
 * - evidence S7/S8 и отчёт E11 существуют (проверяется в финальном прогоне).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC = join(ROOT, 'src');
const EXT = ['.ts', '.tsx'];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

function productFiles(): string[] {
  return walk(SRC).filter(
    (file) =>
      EXT.some((ext) => file.endsWith(ext)) &&
      !file.includes('__tests__') &&
      !file.startsWith(join(SRC, 'test')) &&
      !file.endsWith('.test.ts') &&
      !file.endsWith('.test.tsx'),
  );
}

function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function matching(pattern: RegExp): string[] {
  return productFiles()
    .filter((file) => pattern.test(codeOf(read(file))))
    .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
    .sort();
}

describe('E11: cutover и отсутствие v1 note-путей (AD-59)', () => {
  it('в продуктовом коде нет retired /v1 note-путей и notespaces-yjs-v1', () => {
    expect(
      matching(/\/v1\/notes|\/v1\/sync|\/v1\/occurrences|notespaces-yjs-v1/),
    ).toEqual([]);
  });

  it('v2 note-scoped поверхность и новый субпротокол на месте', () => {
    const api = codeOf(read(join(SRC, 'shared', 'api', 'endpoints.ts')));
    expect(api).toContain('leasePaths');
    expect(api).toContain('firstSavedVersion');
    const frames = codeOf(read(join(SRC, 'protocol', 'frames.ts')));
    expect(frames).toContain('notespaces-yjs-v2');
  });
});

describe('E11: офлайн-черновик/копия и миграция (S7, S8)', () => {
  it('новые COPY-ключи и testID объявлены и используются страницей', () => {
    expect(COPY.noteView.offlineDraft.length).toBeGreaterThan(0);
    expect(COPY.noteView.leaseLost.length).toBeGreaterThan(0);
    expect(COPY.noteView.versionConflict.length).toBeGreaterThan(0);
    expect(COPY.noteView.openCopy).toBe('Open copy');

    const page = codeOf(
      read(join(SRC, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx')) +
        read(join(SRC, 'entities', 'note', 'model', 'editSessionState.ts')),
    );
    for (const testId of [
      'note-view-offline-draft',
      'note-view-lease-lost',
      'note-view-version-conflict',
      'note-view-open-copy',
      'note-view-save-draft',
    ]) {
      expect(page).toContain(testId);
    }
  });

  it('миграция 0010 и офлайн-модули существуют, второго контентного склада нет', () => {
    expect(
      existsSync(join(SRC, 'shared', 'lib', 'storage', 'migrations', '0010_offline_drafts.ts')),
    ).toBe(true);
    expect(
      existsSync(join(SRC, 'shared', 'lib', 'content', 'draft', 'draftRepository.ts')),
    ).toBe(true);
    expect(existsSync(join(SRC, 'shared', 'lib', 'sync', 'draftCopy.ts'))).toBe(true);

    // note_drafts хранит метаданные, а не BLOB/state документа.
    const migration = read(
      join(SRC, 'shared', 'lib', 'storage', 'migrations', '0010_offline_drafts.ts'),
    );
    const table = migration.slice(migration.indexOf('CREATE TABLE note_drafts'));
    expect(table).toContain('base_saved_revision INTEGER NOT NULL');
    expect(table).not.toMatch(/\bstate\s+BLOB\b|\bupdate\s+BLOB\b/);
  });

  it('нет peer/awareness-политики и продуктового awareness-модуля', () => {
    expect(matching(/resolveReorderPolicy|REORDER_BLOCKED_PEER|peerCount|checklistPeers|getAwareness|subscribeAwareness/)).toEqual([]);
    expect(existsSync(join(SRC, 'shared', 'lib', 'content', 'checklist', 'policy.ts'))).toBe(false);
    expect(existsSync(join(SRC, 'shared', 'lib', 'realtime', 'awareness.ts'))).toBe(false);
  });
});
