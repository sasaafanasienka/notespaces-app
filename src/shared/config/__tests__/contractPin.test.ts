/**
 * Пин контракта как гейт (AD-15, AD-45, AD-59).
 *
 * Тест сверяет байты закреплённого релиза 2.0.0 с `checksums.sha256` и требует,
 * чтобы типы, из которых компилируется клиент, были байт-идентичны релизным, а
 * фикстуры — байтам, зафиксированным в `contracts/README.md`. Поэтому любая
 * ручная правка `openapi.d.ts` или подмена релиза падает в `npm run ci`.
 *
 * `node:fs`/`node:crypto` здесь допустимы: тесты исполняются в Node и в бандл
 * не попадают.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  MINIMUM_SUPPORTED_CONTRACT_VERSION,
} from '../env';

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

const RELEASE_DIR = 'contracts/releases/2.0.0/';

/** sha256 `contracts/fixtures.yaml` 2.0.0 (содержимое backend 2.0.0, LF). */
const FIXTURES_SHA256 =
  'cefea074a2ae99026a24b710068038f1441c5e567259ecf7dca5daf95c685977';

describe('contract release pin (2.0.0)', () => {
  const checksums = parseChecksums(
    readRepoFile(`${RELEASE_DIR}checksums.sha256`).toString('utf8'),
  );

  it('declares the pinned release version and minimum supported version', () => {
    expect(CONTRACT_VERSION).toBe('2.0.0');
    expect(MINIMUM_SUPPORTED_CONTRACT_VERSION).toBe('2.0.0');

    const openapi = readRepoFile(`${RELEASE_DIR}openapi.yaml`).toString('utf8');
    expect(openapi).toContain('version: 2.0.0');

    const asyncapi = readRepoFile(`${RELEASE_DIR}asyncapi.yaml`).toString('utf8');
    expect(asyncapi).toContain('version: 2.0.0');
    expect(asyncapi).toContain('notespaces-yjs-v2');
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

  it('pins a realtime sync-core 2.0.0 compatible with the client yjs build', () => {
    const syncCore = JSON.parse(
      readRepoFile(`${RELEASE_DIR}sync-core.json`).toString('utf8'),
    ) as {
      contractVersion: string;
      syncCore: {
        package: string;
        version: string;
        minimumContractVersion: string;
        yjs: string;
        yProtocols: string;
        documentSchemaVersion: number;
        maxEncodedDocumentBytes: number;
        maxEncodedUpdateBytes: number;
        editLeaseTtlSeconds: number;
        editLeaseHeartbeatSeconds: number;
      };
    };

    expect(syncCore.contractVersion).toBe(CONTRACT_VERSION);
    expect(syncCore.syncCore.package).toBe('notespaces-yjs-v2');
    expect(syncCore.syncCore.version).toBe('2.0.0');
    expect(syncCore.syncCore.minimumContractVersion).toBe('2.0.0');
    expect(syncCore.syncCore.yjs).toBe('13.6.33');
    expect(syncCore.syncCore.yProtocols).toBe('1.0.7');
    expect(syncCore.syncCore.documentSchemaVersion).toBe(1);
    expect(syncCore.syncCore.maxEncodedDocumentBytes).toBe(524288);
    expect(syncCore.syncCore.maxEncodedUpdateBytes).toBe(921600);
    expect(syncCore.syncCore.editLeaseTtlSeconds).toBe(30);
    expect(syncCore.syncCore.editLeaseHeartbeatSeconds).toBe(10);
  });

  it('pins the 2.0.0 contract fixtures used by CI (AD-44)', () => {
    const fixtures = readRepoFile('contracts/fixtures.yaml');

    expect(sha256(fixtures)).toBe(FIXTURES_SHA256);

    const text = fixtures.toString('utf8');
    expect(text).toContain('noteContentBootstrap:');
    expect(text).toContain('noteId: 01K8E9J6DGNQ4X2ZH4T7W3C5YM');
    expect(text).toContain('yjsSchema:');
    expect(text).toContain('refresh:');
    expect(text).toContain('exclusiveEditing:');
    expect(text).toContain('realtimeV2Frames:');
    expect(text).toContain('retiredV1:');
    expect(text).toContain('SAVED_REVISION_CONFLICT');
    expect(text).toContain('NOTE_BUSY');
  });

  it('keeps release 1.1.0 as immutable history', () => {
    const historyChecksums = parseChecksums(
      readRepoFile('contracts/releases/1.1.0/checksums.sha256').toString('utf8'),
    );

    expect(historyChecksums.map(([, file]) => file).sort()).toEqual([
      'asyncapi.yaml',
      'openapi.d.ts',
      'openapi.yaml',
      'sync-core.json',
    ]);

    for (const [expected, file] of historyChecksums) {
      expect(sha256(readRepoFile(`contracts/releases/1.1.0/${file}`))).toBe(expected);
    }
  });
});
