import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  CONDITIONAL_MATRIX,
  CONTENT_LIMITS,
  DENIAL_MATRIX,
  DUPLICATE_CHECKLIST_ITEM,
  EMPTY_DOCUMENTS,
  ETAG_DOMAIN,
  ETAG_SCHEME,
  ETAG_VECTORS,
  NOTE_CONTENT_ENCODING,
  REFRESH_TRACES,
  YJS_SCHEMA,
  YJS_SCHEMA_ROOTS,
  type EtagVector,
} from './contractFixtures';

/**
 * Построчная сверка транскрипции с пиновым `contracts/fixtures.yaml` (AC11).
 *
 * Три независимых утверждения:
 * 1. каждая транскрибированная строка существует в файле ровно в том виде, в
 *    каком она записана в YAML (поэтому YAML-библиотека не нужна и не
 *    появляется);
 * 2. количество элементов в секции совпадает с транскрипцией — иначе «сверка»
 *    проходила бы при потерянной строке;
 * 3. ETag-векторы пересчитаны независимо от файла и от транскрипции:
 *    `sha256(domain || 0x00 || noteId || 0x00 || generation || 0x00 ||
 *    stateVectorBytes)` → base64url без паддинга → 43 символа → `ncb1.<…>`,
 *    строка ровно 50 символов.
 *
 * sha256 самого файла и его пин проверяет `contractPin.test.ts` (AC11 требует
 * не дублировать эту проверку).
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

/** Делит YAML на секции верхнего уровня: `key:` без отступа открывает секцию. */
function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const topLevel = /^([A-Za-z][A-Za-z0-9]*):/.exec(rawLine);
    if (topLevel !== null) {
      current = [];
      sections.set(topLevel[1] as string, current);
      continue;
    }
    current.push(rawLine.trim());
  }

  return sections;
}

const SECTIONS = splitSections(FIXTURES);

function linesOf(section: string): string[] {
  const lines = SECTIONS.get(section);
  expect(lines, `section ${section} must exist in contracts/fixtures.yaml`).toBeDefined();
  return lines as string[];
}

function expectLines(section: string, expected: readonly string[]): void {
  const lines = linesOf(section);
  for (const line of expected) {
    expect(lines).toContain(line);
  }
}

function countLines(section: string, pattern: RegExp): number {
  return linesOf(section).filter((line) => pattern.test(line)).length;
}

function hexToBytes(hex: string): Buffer {
  return Buffer.from(hex.replaceAll(' ', ''), 'hex');
}

function bytesToHex(bytes: Buffer): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

/**
 * Независимый пересчёт ETag по объявленной схеме (AC11).
 * `decimal(generation)` — именно десятичная запись числа в UTF-8.
 */
function recomputeEtag(vector: EtagVector): string {
  const payload = Buffer.concat([
    Buffer.from(ETAG_DOMAIN, 'utf8'),
    Buffer.from([0x00]),
    Buffer.from(vector.noteId, 'utf8'),
    Buffer.from([0x00]),
    Buffer.from(String(vector.noteGeneration), 'utf8'),
    Buffer.from([0x00]),
    hexToBytes(vector.stateVector),
  ]);

  const digest = createHash('sha256').update(payload).digest('base64url');

  return `"ncb1.${digest}"`;
}

describe('contract fixtures transcription', () => {
  it('transcribes the bootstrap encoding and the ETag scheme (AC11)', () => {
    expectLines('noteContentBootstrap', [
      `encoding: ${NOTE_CONTENT_ENCODING}`,
      `scheme: '${ETAG_SCHEME}'`,
      `domain: ${ETAG_DOMAIN}`,
    ]);
  });

  it('transcribes both empty documents with their base64 and hex bytes (AC11)', () => {
    const expected: string[] = [];
    for (const document of EMPTY_DOCUMENTS) {
      expected.push(
        `- name: ${document.name}`,
        `updateBase64: ${document.updateBase64}`,
        `stateVectorBase64: ${document.stateVectorBase64}`,
        `roots: [${document.roots.join(', ')}]`,
        `actorByteEquality: ${document.actorByteEquality}`,
      );
    }
    expectLines('noteContentBootstrap', expected);

    expect(countLines('noteContentBootstrap', /^updateBase64: /)).toBe(
      EMPTY_DOCUMENTS.length,
    );
    expect(countLines('noteContentBootstrap', /^stateVectorBase64: /)).toBe(
      EMPTY_DOCUMENTS.length,
    );

    // base64- и hex-представления обязаны быть одними и теми же байтами.
    for (const document of EMPTY_DOCUMENTS) {
      const schema = YJS_SCHEMA.find((entry) => entry.name === document.fixture);
      expect(schema, `yjsSchema entry for ${document.fixture}`).toBeDefined();

      const update = Buffer.from(document.updateBase64, 'base64');
      const stateVector = Buffer.from(document.stateVectorBase64, 'base64');

      expect(bytesToHex(update)).toBe((schema as { updateHex: string }).updateHex);
      expect(bytesToHex(stateVector)).toBe(
        (schema as { stateVectorHex: string }).stateVectorHex,
      );
      // Канонический base64: перекодирование даёт ту же строку.
      expect(update.toString('base64')).toBe(document.updateBase64);
      expect(stateVector.toString('base64')).toBe('AQEC');
      expect(document.stateVectorBase64.length).toBe(4);
    }
  });

  it('transcribes all four ETag vectors and recomputes each one independently (AC11)', () => {
    expect(ETAG_VECTORS).toHaveLength(4);

    expectLines(
      'noteContentBootstrap',
      ETAG_VECTORS.flatMap((vector) => [
        `- name: ${vector.name}`,
        `noteId: ${vector.noteId}`,
        `noteGeneration: ${vector.noteGeneration}`,
        `stateVector: "${vector.stateVector}"`,
        // В фикстуре ETag записан одинарными кавычками, а сам валидатор — в
        // двойных: это часть нормативного значения.
        `etag: '${vector.etag}'`,
      ]),
    );

    expect(
      countLines('noteContentBootstrap', /^etag: '"ncb1\.[A-Za-z0-9_-]{43}"'$/),
    ).toBe(ETAG_VECTORS.length);

    for (const vector of ETAG_VECTORS) {
      const recomputed = recomputeEtag(vector);

      expect(recomputed).toBe(vector.etag);
      expect(vector.etag).toHaveLength(50);
      expect(vector.etag.startsWith('"ncb1.')).toBe(true);
      expect(vector.etag.slice('"ncb1.'.length, -1)).toHaveLength(43);
    }

    // Векторы различаются только одним входом — иначе пересчёт ничего не
    // доказывал бы.
    expect(new Set(ETAG_VECTORS.map((vector) => vector.etag)).size).toBe(4);
    expect(
      new Set(
        ETAG_VECTORS.map(
          (vector) => `${vector.noteId}:${vector.noteGeneration}:${vector.stateVector}`,
        ),
      ).size,
    ).toBe(4);
  });

  it('transcribes the whole conditional matrix (AC11)', () => {
    expectLines(
      'noteContentBootstrap',
      CONDITIONAL_MATRIX.map(
        (entry) => `- { name: ${entry.name}, response: ${entry.response} }`,
      ),
    );

    expect(
      countLines('noteContentBootstrap', /^- \{ name: .+, response: \d{3} \}$/),
    ).toBe(CONDITIONAL_MATRIX.length);
  });

  it('transcribes the whole denial matrix (AC11)', () => {
    expectLines(
      'noteContentBootstrap',
      DENIAL_MATRIX.map(([scenario, status]) => `${scenario}: ${status}`),
    );

    expect(countLines('noteContentBootstrap', /^[A-Za-z]+: (404|409|503)$/)).toBe(
      DENIAL_MATRIX.length,
    );
  });

  it('transcribes the content limits (AC11)', () => {
    expectLines('noteContentBootstrap', [
      `maxEncodedDocumentBytes: ${CONTENT_LIMITS.maxEncodedDocumentBytes}`,
      `maxBase64Characters: ${CONTENT_LIMITS.maxBase64Characters}`,
    ]);
  });

  it('transcribes the refresh traces (AC11)', () => {
    expectLines(
      'refresh',
      REFRESH_TRACES.flatMap((trace) => [
        `- name: ${trace.name}`,
        `sameRequestId: ${String(trace.sameRequestId)}`,
        `elapsedSeconds: ${trace.elapsedSeconds}`,
        `result: ${trace.result}`,
      ]),
    );

    expect(countLines('refresh', /^- name: /)).toBe(REFRESH_TRACES.length);
  });

  it('transcribes the yjs schema documents and their roots (AC11)', () => {
    expectLines(
      'yjsSchema',
      YJS_SCHEMA.flatMap((schema) => [
        `- name: ${schema.name}`,
        `update: "${schema.updateHex}"`,
        `stateVector: "${schema.stateVectorHex}"`,
      ]),
    );
    expectLines('yjsSchema', YJS_SCHEMA_ROOTS);
    expectLines('yjsSchema', [
      `- name: ${DUPLICATE_CHECKLIST_ITEM.name}`,
      `result: ${DUPLICATE_CHECKLIST_ITEM.result}`,
      `atomic: ${String(DUPLICATE_CHECKLIST_ITEM.atomic)}`,
      `duplicateItemId: "${DUPLICATE_CHECKLIST_ITEM.duplicateItemId}"`,
    ]);

    expect(countLines('yjsSchema', /^- name: /)).toBe(
      YJS_SCHEMA.length + 1, // два пустых документа и отвергаемый дубль
    );
  });
});
