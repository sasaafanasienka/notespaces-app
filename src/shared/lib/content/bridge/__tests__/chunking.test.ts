/**
 * Чанки моста (E4-S2, AC1; AD-27).
 *
 * Что доказывается: режется ровно 262 144 Б **исходных** байт (не base64-длины),
 * конец последовательности — отдельное сообщение `end` того же конверта, а
 * обратная сборка даёт байт-в-байт тот же апдейт. Отдельная проверка — скан
 * исходников: числа `262 144` вне `src/shared/config/editor.ts` нет.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { EDITOR_BRIDGE_CHUNK_BYTES } from '../../../../config/editor';
import { parseBridgeMessage } from '../envelope';
import { createBridgeSequence, encodeBridgeSequence, splitIntoChunks } from '../chunking';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));

function bytes(length: number): Uint8Array {
  const result = new Uint8Array(length);

  for (let index = 0; index < length; index += 1) result[index] = (index * 17 + 3) % 256;

  return result;
}

/** Документ v1 с телом из `paragraph`-ов: 100 КиБ текста (AC1, § G.1). */
function createBodyDocument(bytesOfText: number): Y.Doc {
  const doc = new Y.Doc();
  const body = doc.getXmlFragment('body');

  doc.transact(() => {
    let written = 0;
    while (written < bytesOfText) {
      const element = new Y.XmlElement('paragraph');
      const text = new Y.XmlText();
      // Кириллица — два байта в UTF-8: длина текста в байтах, а не в символах.
      const chunk = 'я'.repeat(200);
      text.insert(0, chunk);
      element.insert(0, [text]);
      body.insert(body.length, [element]);
      written += Buffer.byteLength(chunk, 'utf8');
    }
  });

  return doc;
}

function walk(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;

    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else files.push(fullPath);
  }

  return files;
}

describe('чанки моста', () => {
  it('режет по 262 144 Б исходных байт с точностью до байта', () => {
    expect(splitIntoChunks(bytes(0))).toEqual([]);

    const exact = splitIntoChunks(bytes(EDITOR_BRIDGE_CHUNK_BYTES));
    expect(exact).toHaveLength(1);
    expect(exact[0]?.length).toBe(EDITOR_BRIDGE_CHUNK_BYTES);

    const oneMore = splitIntoChunks(bytes(EDITOR_BRIDGE_CHUNK_BYTES + 1));
    expect(oneMore).toHaveLength(2);
    expect(oneMore[0]?.length).toBe(EDITOR_BRIDGE_CHUNK_BYTES);
    expect(oneMore[1]?.length).toBe(1);

    const large = splitIntoChunks(bytes(EDITOR_BRIDGE_CHUNK_BYTES * 2 + 5));
    expect(large.map((chunk) => chunk.length)).toEqual([
      EDITOR_BRIDGE_CHUNK_BYTES,
      EDITOR_BRIDGE_CHUNK_BYTES,
      5,
    ]);
  });

  it('считает байты апдейта, а не длину base64', () => {
    const payload = bytes(EDITOR_BRIDGE_CHUNK_BYTES + 1);
    const messages = encodeBridgeSequence('document', payload);
    const chunks = messages.slice(0, -1).map((message) => {
      const parsed = parseBridgeMessage(message);
      if (!parsed.ok) throw new Error(parsed.code);

      return parsed.bytes;
    });

    // base64 от 262 144 Б — это 349 528 символов; чанк обязан оставаться в
    // исходных байтах, иначе полезная нагрузка была бы на треть меньше.
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.length).toBe(EDITOR_BRIDGE_CHUNK_BYTES);
    expect(chunks[1]?.length).toBe(1);
  });

  it('закрывает последовательность отдельным сообщением end', () => {
    const messages = encodeBridgeSequence('update', bytes(10));
    const parsed = parseBridgeMessage(messages[messages.length - 1] ?? '');

    expect(messages).toHaveLength(2);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.envelope.type).toBe('end');
    expect(parsed.bytes.length).toBe(0);
    expect(JSON.parse(messages[0] ?? '{}')).toMatchObject({ v: 1, type: 'update' });
  });

  it('собирает последовательность обратно байт-в-байт', () => {
    const payload = bytes(EDITOR_BRIDGE_CHUNK_BYTES + 123);
    const sequence = createBridgeSequence('document');

    for (const chunk of splitIntoChunks(payload)) expect(sequence.push(chunk)).toBe(true);

    expect(Array.from(sequence.take())).toEqual(Array.from(payload));
  });

  it('отдаёт документ 100 КиБ одним чанком и тем же апдейтом', () => {
    const doc = createBodyDocument(100 * 1024);
    const state = Y.encodeStateAsUpdate(doc);
    const messages = encodeBridgeSequence('document', state);
    const parsed = parseBridgeMessage(messages[0] ?? '');

    doc.destroy();

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 100 КиБ текста по § G.1 — ≈135 КиБ документа, то есть меньше одного чанка.
    expect(parsed.bytes.length).toBe(state.length);
    expect(parsed.bytes.length).toBeLessThan(EDITOR_BRIDGE_CHUNK_BYTES);
    expect(Array.from(parsed.bytes)).toEqual(Array.from(state));
  });

  it('не повторяет число 262 144 вне src/shared/config/editor.ts', () => {
    const roots = [
      join(PROJECT_ROOT, 'src', 'shared', 'lib', 'content', 'bridge'),
      join(PROJECT_ROOT, 'src', 'widgets', 'editor-host'),
      join(PROJECT_ROOT, 'editor-web', 'src'),
    ];
    const offenders: string[] = [];

    for (const root of roots) {
      for (const file of walk(root)) {
        if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;

        const content = readFileSync(file, 'utf8');
        // Ищется литерал в коде (`262144`/`262_144`): в комментариях число
        // пишется словами «262 144», и это не второй источник истины.
        if (/262_?144/.test(content)) offenders.push(relative(PROJECT_ROOT, file));
      }
    }

    expect(offenders).toEqual([]);
  });
});
