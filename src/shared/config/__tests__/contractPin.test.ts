/**
 * Пин контракта как гейт (AD-15, AD-45).
 *
 * Тест не «проверяет константу»: он сверяет байты закреплённого релиза с
 * `checksums.sha256` и требует, чтобы типы, из которых компилируется клиент,
 * были байт-идентичны релизным. Поэтому любая ручная правка `openapi.d.ts` или
 * подмена релиза падает в `npm run ci`, а не всплывает в рантайме.
 *
 * `node:fs`/`node:crypto` здесь допустимы: тесты исполняются в Node
 * (`vitest.config.ts`, `environment: 'node'`) и в бандл не попадают.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CONTRACT_VERSION } from '../env';

const ROOT = new URL('../../../../', import.meta.url);

function readRepoFile(relativePath: string): Buffer {
  return readFileSync(fileURLToPath(new URL(relativePath, ROOT)));
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Строки `sha256sum`-формата: `<hex>  <file>`. */
function parseChecksums(text: string): readonly (readonly [string, string])[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
      if (match === null) {
        throw new Error(`Unparsable checksum line: ${line}`);
      }
      return [match[1] as string, match[2] as string] as const;
    });
}

const RELEASE_DIR = 'contracts/releases/1.1.0/';

describe('contract release pin', () => {
  const checksums = parseChecksums(
    readRepoFile(`${RELEASE_DIR}checksums.sha256`).toString('utf8'),
  );

  it('declares the pinned release version', () => {
    expect(CONTRACT_VERSION).toBe('1.1.0');
    const openapi = readRepoFile(`${RELEASE_DIR}openapi.yaml`).toString('utf8');
    expect(openapi).toContain('version: 1.1.0');
  });

  it('lists four checksummed artifacts', () => {
    expect(checksums.map(([, file]) => file).sort()).toEqual([
      'asyncapi.yaml',
      'openapi.d.ts',
      'openapi.yaml',
      'sync-core.json',
    ]);
  });

  it.each(checksums)('verifies %s of %s', (expected, file) => {
    expect(sha256(readRepoFile(`${RELEASE_DIR}${file}`))).toBe(expected);
  });

  it('keeps generated client types byte-identical to the released types', () => {
    const released = readRepoFile(`${RELEASE_DIR}openapi.d.ts`);
    const generated = readRepoFile('contracts/generated/openapi.d.ts');

    expect(sha256(generated)).toBe(sha256(released));
  });

  it('pins a realtime sync-core compatible with the client yjs build', () => {
    const syncCore = JSON.parse(
      readRepoFile(`${RELEASE_DIR}sync-core.json`).toString('utf8'),
    ) as {
      contractVersion: string;
      syncCore: { yjs: string; documentSchemaVersion: number; maxEncodedDocumentBytes: number };
    };

    expect(syncCore.contractVersion).toBe(CONTRACT_VERSION);
    expect(syncCore.syncCore.yjs).toBe('13.6.33');
    expect(syncCore.syncCore.documentSchemaVersion).toBe(1);
    expect(syncCore.syncCore.maxEncodedDocumentBytes).toBe(512 * 1024);
  });

  it('pins the contract fixtures used by CI (AD-44)', () => {
    // Хеш байтов коммита `31585e6` (`git cat-file blob`), а не рабочей копии: релиз 1.1.0
    // фикстуры не публикует, а генераторный fingerprint в шапке `openapi.d.ts` на Windows
    // не воспроизводится. Копия обязана остаться неизменной (см. `contracts/README.md`).
    const fixtures = readRepoFile('contracts/fixtures.yaml');

    expect(sha256(fixtures)).toBe(
      '521dfc3d116940edec5d9823f833039f2e4f20b35f22000ec959cdfb1ca3ff0a',
    );

    const text = fixtures.toString('utf8');
    expect(text).toContain('noteContentBootstrap:');
    expect(text).toContain('noteId: 01K8E9J6DGNQ4X2ZH4T7W3C5YM');
    expect(text).toContain('yjsSchema:');
    expect(text).toContain('refresh:');
  });
});
