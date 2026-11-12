import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Зависимости протокола (AC1, инвариант 2 эпика).
 *
 * `y-protocols` — единственная новая зависимость, точным пином. `yjs` и `lib0`
 * остаются точными пинами контракта 1.1.0. Запрещённые пакеты (`y-websocket`,
 * `isomorphic-ws`, `ws`, `uuid`, YAML-парсер, TanStack Query) не должны
 * появиться ни в `dependencies`, ни в `devDependencies`: тест падает раньше, чем
 * это заметит ревью.
 *
 * `package-lock.json` читается как JSON: он доказывает, что `yjs`/`lib0` не
 * задвоились через транзитивные зависимости `y-protocols`.
 */

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

interface PackageManifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  readFileSync(`${ROOT}/package.json`, 'utf8'),
) as PackageManifest;

interface PackageLockEntry {
  readonly version?: string;
  readonly dependencies?: Record<string, string>;
}

interface PackageLock {
  readonly lockfileVersion: number;
  readonly packages: Record<string, PackageLockEntry>;
}

const lock = JSON.parse(
  readFileSync(`${ROOT}/package-lock.json`, 'utf8'),
) as PackageLock;

const FORBIDDEN_PACKAGES = [
  'y-websocket',
  'isomorphic-ws',
  'ws',
  'uuid',
  '@tanstack/react-query',
  'yaml',
  'js-yaml',
];

function entriesNamed(packageName: string): Array<[string, PackageLockEntry]> {
  return Object.entries(lock.packages).filter(
    ([path]) => path === `node_modules/${packageName}` || path.endsWith(`/node_modules/${packageName}`),
  );
}

describe('protocol dependencies (AC1)', () => {
  it('adds y-protocols as an exact pin', () => {
    expect(manifest.dependencies?.['y-protocols']).toBe('1.0.7');
    expect(manifest.dependencies?.['y-protocols']).not.toMatch(/^[\^~]/);
  });

  it('keeps yjs and lib0 pinned to the contract versions', () => {
    expect(manifest.dependencies?.yjs).toBe('13.6.33');
    expect(manifest.dependencies?.lib0).toBe('0.2.120');
    expect(manifest.dependencies?.yjs).not.toMatch(/^[\^~]/);
    expect(manifest.dependencies?.lib0).not.toMatch(/^[\^~]/);
  });

  it('contains no forbidden realtime, id or parser packages', () => {
    const declared = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
    };

    for (const forbidden of FORBIDDEN_PACKAGES) {
      expect(Object.keys(declared), `forbidden package ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('resolves exactly one version of each protocol package in the lockfile', () => {
    for (const [name, version] of [
      ['yjs', '13.6.33'],
      ['lib0', '0.2.120'],
      ['y-protocols', '1.0.7'],
    ] as const) {
      const entries = entriesNamed(name);
      expect(entries, `${name} must be installed exactly once`).toHaveLength(1);
      expect(entries[0]?.[0]).toBe(`node_modules/${name}`);
      expect(entries[0]?.[1].version).toBe(version);
    }
  });

  it('lets y-protocols share the root lib0 instead of nesting a second copy', () => {
    const yProtocols = lock.packages['node_modules/y-protocols'];

    expect(yProtocols?.dependencies?.lib0).toBe('^0.2.85');
    expect(lock.packages['node_modules/lib0']?.version).toBe('0.2.120');
    expect(entriesNamed('lib0')).toHaveLength(1);
  });

  it('uses lockfile format 3, which is what npm 10 writes', () => {
    expect(lock.lockfileVersion).toBe(3);
  });
});
