import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { encodeDurableStateVector } from '../durableStateVector';
import { decodeFrame, encodeFrame } from '../frames';
import { encodePing, encodePong } from '../ping';
import {
  CONTRACT_FRAME_VECTORS,
  EMPTY_DURABLE_STATE_VECTOR_HEX,
  PING_PONG_ABC_HEX,
  REALTIME_ENCODING,
  bytesToHex,
  hexToBytes,
} from './contractFrames';

/**
 * Построчная сверка транскрипции с пиновым `contracts/fixtures.yaml` (AC3).
 *
 * YAML-парсера в стеке нет: файл читается как текст, делится на секции верхнего
 * уровня, и каждая транскрибированная строка обязана найтись в секции
 * `realtimeFrames` ровно в том виде, в каком записана в контракте. Отдельно
 * проверяется количество векторов — иначе сверка проходила бы при потерянной
 * строке.
 *
 * Вторая половина теста — не текст, а байты: кодек обязан воспроизвести все три
 * вектора и различить `PING`/`PONG` направлением, а не содержимым.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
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

describe('realtimeFrames contract vectors (AC3)', () => {
  it('transcribes every vector line from the pinned fixtures file', () => {
    const lines = linesOf('realtimeFrames');

    expect(lines).toContain(`encoding: ${REALTIME_ENCODING}`);

    for (const vector of CONTRACT_FRAME_VECTORS) {
      expect(lines).toContain(`- name: ${vector.name}`);
      expect(lines).toContain(`direction: ${vector.direction}`);
      expect(lines).toContain(`hex: "${vector.hex}"`);
      if (vector.meaning !== undefined) {
        expect(lines).toContain(`meaning: ${vector.meaning}`);
      }
    }
  });

  it('transcribes exactly the three contract vectors, not more and not fewer', () => {
    const lines = linesOf('realtimeFrames');

    expect(CONTRACT_FRAME_VECTORS).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('direction: '))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('hex: '))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('meaning: '))).toHaveLength(1);
  });

  it('encodes ping abc byte-for-byte', () => {
    expect(bytesToHex(encodePing('abc'))).toBe(PING_PONG_ABC_HEX);
    expect(bytesToHex(encodePing('abc'))).toBe(CONTRACT_FRAME_VECTORS[0]?.hex);
  });

  it('encodes pong abc with the same bytes as ping abc', () => {
    expect(bytesToHex(encodePong('abc'))).toBe(PING_PONG_ABC_HEX);
    expect(bytesToHex(encodePong('abc'))).toBe(bytesToHex(encodePing('abc')));
  });

  it('encodes the empty durable state vector as 02 01 00', () => {
    expect(bytesToHex(encodeDurableStateVector(new Uint8Array([0x00])))).toBe(
      EMPTY_DURABLE_STATE_VECTOR_HEX,
    );
    expect(bytesToHex(encodeDurableStateVector(new Uint8Array([0x00])))).toBe(
      CONTRACT_FRAME_VECTORS[2]?.hex,
    );
  });

  it('decodes the same ping bytes as PING client-to-server', () => {
    const bytes = hexToBytes(PING_PONG_ABC_HEX);
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });

    expect(frame.frameType).toBe('PING');
    expect(frame.frameType === 'PING' ? bytesToHex(frame.payload) : '').toBe('61 62 63');
  });

  it('decodes the same ping bytes as PONG server-to-client', () => {
    const bytes = hexToBytes(PING_PONG_ABC_HEX);
    const frame = decodeFrame(bytes, { direction: 'server-to-client' });

    expect(frame.frameType).toBe('PONG');
    expect(frame.frameType === 'PONG' ? bytesToHex(frame.payload) : '').toBe('61 62 63');
  });

  it('decodes 02 01 00 as DURABLE_STATE_VECTOR with payload 0x00', () => {
    const bytes = hexToBytes(EMPTY_DURABLE_STATE_VECTOR_HEX);
    const frame = decodeFrame(bytes, { direction: 'server-to-client' });

    expect(frame.frameType).toBe('DURABLE_STATE_VECTOR');
    expect(frame.frameType === 'DURABLE_STATE_VECTOR' ? [...frame.payload] : []).toEqual([0]);
  });

  it('lets encodeFrame produce the same three bytes when direction is explicit', () => {
    const payload = new TextEncoder().encode('abc');

    expect(
      bytesToHex(encodeFrame({ frameType: 'PING', payload }, { direction: 'client-to-server' })),
    ).toBe(CONTRACT_FRAME_VECTORS[0]?.hex);

    expect(
      bytesToHex(encodeFrame({ frameType: 'PONG', payload }, { direction: 'server-to-client' })),
    ).toBe(CONTRACT_FRAME_VECTORS[1]?.hex);

    expect(
      bytesToHex(
        encodeFrame(
          { frameType: 'DURABLE_STATE_VECTOR', payload: new Uint8Array([0x00]) },
          { direction: 'server-to-client' },
        ),
      ),
    ).toBe(CONTRACT_FRAME_VECTORS[2]?.hex);
  });

  it('classifies every transcribed vector by its declared direction', () => {
    const expectedFrameType = ['PING', 'PONG', 'DURABLE_STATE_VECTOR'];

    CONTRACT_FRAME_VECTORS.forEach((vector, index) => {
      const frame = decodeFrame(hexToBytes(vector.hex), { direction: vector.direction });
      expect(frame.frameType).toBe(expectedFrameType[index]);
    });
  });
});
