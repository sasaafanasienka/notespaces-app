/**
 * Сверка кодека с пиновыми фикстурами контракта (AC2).
 *
 * YAML-парсера в стеке нет, поэтому значения перенесены в TypeScript
 * (`contractFixtures.ts`), а сам перенос построчно сверяется с
 * `contracts/fixtures.yaml` в `src/shared/api/__tests__/contractFixtures.test.ts`
 * (E2-S1). Здесь проверяется **смысл** этих значений:
 *
 * 1. `updateBase64`/`stateVectorBase64` пустых TEXT- и CHECKLIST-документов —
 *    те же байты, что hex-векторы `yjsSchema`; `stateVectorBase64` равен base64
 *    от `01 01 02` (`AQEC`);
 * 2. все четыре ETag-вектора пересчитываются независимо:
 *    `sha256(domain ‖ 0x00 ‖ noteId ‖ 0x00 ‖ decimal(generation) ‖ 0x00 ‖
 *    stateVectorBytes)` → base64url без паддинга → `"ncb1." + … + '"'` длиной
 *    ровно 50 символов;
 * 3. `conditional`-матрица закреплена как таблица ожидаемых статусов и
 *    прогоняется на `FakeTransport` через настоящий `shared/api`-клиент.
 *
 * Сеть не используется: `FakeTransport` объявляет ответы явно, `globalThis.fetch`
 * в тестах бросает (инвариант 3 эпика 2).
 */

import { createHash } from 'node:crypto';

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import {
  CONDITIONAL_MATRIX,
  EMPTY_DOCUMENTS,
  ETAG_DOMAIN,
  ETAG_VECTORS,
  YJS_SCHEMA,
  type EtagVector,
} from '../../../../api/__tests__/contractFixtures';
import { createApiClient } from '../../../../api/client';
import { FakeTransport } from '../../../../api/__tests__/fakeTransport';
import { applyNoteContent } from '../../document';
import { decodeBase64, encodeBase64 } from '../base64';
import { fetchNoteContent } from '../../bootstrap';

/** hex-вектор фикстуры (`01 01 02`) в байты. */
function hexBytes(hex: string): Uint8Array {
  const digits = hex.replace(/\s+/g, '');
  const bytes = new Uint8Array(digits.length / 2);

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join(' ');
}

/** base64url без паддинга — форма, в которой живёт ETag (AD-54). */
function base64UrlUnpadded(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/**
 * Независимый пересчёт ETag по схеме фикстуры.
 *
 * Считается здесь, а не в продуктовом коде: клиент ETag не вычисляет, он его
 * только хранит и отправляет. Тест обязан уметь пересчитать вектор с нуля,
 * иначе сверка была бы проверкой кода самим собой.
 */
function computeEtag(vector: EtagVector): string {
  const digest = createHash('sha256')
    .update(Buffer.from(ETAG_DOMAIN, 'utf8'))
    .update(Buffer.from([0]))
    .update(Buffer.from(vector.noteId, 'utf8'))
    .update(Buffer.from([0]))
    .update(Buffer.from(String(vector.noteGeneration), 'utf8'))
    .update(Buffer.from([0]))
    .update(Buffer.from(hexBytes(vector.stateVector)))
    .digest();

  return `"ncb1.${base64UrlUnpadded(new Uint8Array(digest))}"`;
}

describe('noteContentBootstrap empty documents (AC2)', () => {
  it('decodes the empty TEXT document into the yjsSchema hex vector', () => {
    const [text] = EMPTY_DOCUMENTS;

    expect(text).toBeDefined();
    const schema = YJS_SCHEMA.find((fixture) => fixture.name === text?.fixture);

    expect(schema).toBeDefined();
    expect(toHex(decodeBase64(text?.updateBase64 ?? ''))).toBe(
      schema?.updateHex.replace(/\s+/g, ' ').toLowerCase(),
    );
    expect(toHex(decodeBase64(text?.stateVectorBase64 ?? ''))).toBe(
      schema?.stateVectorHex.toLowerCase(),
    );
  });

  it('decodes the empty CHECKLIST document into the yjsSchema hex vector', () => {
    const checklist = EMPTY_DOCUMENTS[1];

    expect(checklist).toBeDefined();
    const schema = YJS_SCHEMA.find((fixture) => fixture.name === checklist?.fixture);

    expect(schema).toBeDefined();
    expect(toHex(decodeBase64(checklist?.updateBase64 ?? ''))).toBe(
      schema?.updateHex.replace(/\s+/g, ' ').toLowerCase(),
    );
    expect(checklist?.noteType).toBe('CHECKLIST');
  });

  it('encodes the state vector of an empty document as 01 01 02 — AQEC (AC2)', () => {
    for (const document of EMPTY_DOCUMENTS) {
      const update = decodeBase64(document.updateBase64);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, update);

      const stateVector = Y.encodeStateVector(doc);

      expect(Array.from(stateVector)).toEqual([1, 1, 2]);
      expect(encodeBase64(stateVector)).toBe('AQEC');
      expect(encodeBase64(stateVector)).toBe(document.stateVectorBase64);
    }
  });

  it('materializes the documented roots after applying the empty documents', () => {
    for (const document of EMPTY_DOCUMENTS) {
      const applied = applyNoteContent({
        update: decodeBase64(document.updateBase64),
        noteType: document.noteType,
        noteGeneration: 3,
        content: { noteGeneration: 3, schemaVersion: 1 },
      });

      expect(applied.ok, document.name).toBe(true);

      if (applied.ok) {
        expect([...applied.doc.share.keys()].sort()).toEqual(
          [...document.roots].sort(),
        );
        expect(applied.title).toBeNull();
      }
    }
  });
});

describe('noteContentBootstrap ETag vectors (AC2)', () => {
  it('declares four normative vectors', () => {
    expect(ETAG_VECTORS).toHaveLength(4);
  });

  it('recomputes every vector independently and matches the fixture', () => {
    for (const vector of ETAG_VECTORS) {
      const etag = computeEtag(vector);

      expect(etag).toBe(vector.etag);
      expect(etag).toHaveLength(50);
      expect(etag.startsWith('"ncb1.')).toBe(true);
      expect(etag.endsWith('"')).toBe(true);
    }
  });

  it('changes the validator when generation, note id or state vector changes', () => {
    const validators = ETAG_VECTORS.map((vector) => vector.etag);

    expect(new Set(validators).size).toBe(4);
    // Один и тот же state vector при generation 3 и 4 даёт разные ETag.
    expect(ETAG_VECTORS[0]?.stateVector).toBe(ETAG_VECTORS[1]?.stateVector);
    expect(ETAG_VECTORS[0]?.etag).not.toBe(ETAG_VECTORS[1]?.etag);
  });
});

describe('noteContentBootstrap conditional matrix (AC2, AC3)', () => {
  const matchingEtag = ETAG_VECTORS[0]?.etag ?? '"ncb1.placeholder"';

  function contentBody(noteGeneration: number): string {
    const document = EMPTY_DOCUMENTS[0];

    return JSON.stringify({
      noteId: ETAG_VECTORS[0]?.noteId,
      noteGeneration,
      schemaVersion: 1,
      stateVector: document?.stateVectorBase64 ?? '',
      update: document?.updateBase64 ?? '',
      savedRevision: 1,
    });
  }

  function problemBody(code: string): string {
    return JSON.stringify({
      type: 'about:blank',
      title: code,
      status: code === 'CONFLICT' ? 409 : 404,
      code,
      traceId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    });
  }

  it('covers every row of the fixture table', () => {
    expect(CONDITIONAL_MATRIX.map((row) => row.response)).toEqual([
      304, 304, 304, 200, 200, 404, 409, 200,
    ]);
  });

  it('maps every conditional response to the documented outcome', async () => {
    for (const row of CONDITIONAL_MATRIX) {
      const transport = new FakeTransport([
        row.response === 304
          ? { status: 304, headers: { etag: matchingEtag } }
          : row.response === 200
            ? {
                status: 200,
                headers: { etag: matchingEtag },
                body: contentBody(3),
              }
            : {
                status: row.response,
                headers: { 'content-type': 'application/problem+json' },
                body: problemBody(row.response === 409 ? 'CONFLICT' : 'NOT_FOUND'),
              },
      ]);
      const client = createApiClient({
        transport,
        apiOrigin: 'https://staging.invalid/v1',
      });

      const result = await fetchNoteContent({
        client,
        noteId: ETAG_VECTORS[0]?.noteId ?? 'note',
        etag: null,
      });

      if (row.response === 304) {
        expect(result, row.name).toEqual({ kind: 'not-modified', etag: matchingEtag });
        continue;
      }

      if (row.response === 200) {
        expect(result.kind, row.name).toBe('content');
        continue;
      }

      expect(result, row.name).toMatchObject({
        kind: 'unavailable',
        reason: row.response === 404 ? 'NOT_FOUND' : 'CONFLICT',
        status: row.response,
      });
      expect(transport.remaining).toBe(0);
    }
  });
});



