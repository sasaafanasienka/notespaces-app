import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { decodeFrame } from '../../protocol/frames';
import { encodePing, encodePong } from '../../protocol/ping';
import { encodeDurableStateVector } from '../../protocol/durableStateVector';
import {
  CONTRACT_FRAME_VECTORS,
  bytesToHex,
  hexToBytes,
} from '../../protocol/__tests__/contractFrames';
import {
  DOCUMENT_SCHEMA_VERSION,
  materializeDocumentRoots,
  readDocumentShape,
} from '../../shared/lib/content/document';
import {
  DUPLICATE_CHECKLIST_ITEM_TRACE,
  EMPTY_DOCUMENTS,
  REALTIME_FRAMES_ENCODING,
  REALTIME_FRAME_VECTORS,
  YJS_SCHEMA_DOCUMENTS,
} from './fixtures';

/**
 * Conformance: транскрипция `realtimeFrames`/`yjsSchema` исполняется на пиновом
 * `contracts/fixtures.yaml` (E3-S7, AC1; AD-42, AD-44).
 *
 * Что доказывается и чем:
 * 1. **Построчная сверка** — файл читается как текст (YAML-парсера нет и не
 *    появится), делится на секции верхнего уровня, и каждая транскрибированная
 *    строка обязана найтись ровно в том виде, в каком она записана в контракте.
 *    Количество строк тоже сверяется: иначе сверка проходила бы при потерянном
 *    векторе.
 * 2. **Байты** — три hex-вектора воспроизводятся кодеком S1 байт-в-байт, а не
 *    «по смыслу»: `encodePing('abc')` обязан выдать ровно `03 03 61 62 63`.
 * 3. **Применение** — оба пустых документа применяются к пустому `Y.Doc` и дают
 *    ровно корни `meta`/`title`/`body` (TEXT) и `meta`/`title`/`items`
 *    (CHECKLIST) с `schemaVersion = 1` и `noteType` из фикстуры, а state vector
 *    после применения совпадает с объявленным побайтово.
 * 4. **Согласие транскрипций** — эта запись сверяется с транскрипцией S1
 *    (`contractFrames.ts`) и с base64-представлением S2
 *    (`noteContentBootstrap`): три записи одних байтов не могут разъехаться.
 *
 * `sha256` самого файла и неизменность `contracts/` проверяет
 * `contractPin.test.ts`; здесь она не дублируется (AC1 требует «файлы контракта
 * не тронуты», и это ровно его проверка).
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

describe('realtimeFrames (AC1)', () => {
  it('transcribes the encoding and all three vectors line by line', () => {
    const lines = linesOf('realtimeFrames');

    expect(lines).toContain(`encoding: ${REALTIME_FRAMES_ENCODING}`);

    for (const vector of REALTIME_FRAME_VECTORS) {
      expect(lines).toContain(`- name: ${vector.name}`);
      expect(lines).toContain(`direction: ${vector.direction}`);
      expect(lines).toContain(`hex: "${vector.hex}"`);
      if (vector.meaning !== undefined) {
        expect(lines).toContain(`meaning: ${vector.meaning}`);
      }
    }

    // Порядок и количество: потерянный или лишний вектор обязан валить сверку.
    expect(lines.filter((line) => line.startsWith('- name: '))).toEqual(
      REALTIME_FRAME_VECTORS.map((vector) => `- name: ${vector.name}`),
    );
    expect(lines.filter((line) => line.startsWith('direction: '))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('hex: '))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith('meaning: '))).toHaveLength(1);
  });

  it('reproduces all three vectors byte for byte through the S1 codec', () => {
    const [ping, pong, durableStateVector] = REALTIME_FRAME_VECTORS;

    expect(bytesToHex(encodePing('abc'))).toBe(ping?.hex);
    expect(bytesToHex(encodePong('abc'))).toBe(pong?.hex);
    expect(bytesToHex(encodeDurableStateVector(new Uint8Array([0x00])))).toBe(
      durableStateVector?.hex,
    );

    // Направление — часть контракта: одни и те же байты читаются по-разному.
    for (const vector of REALTIME_FRAME_VECTORS) {
      const frame = decodeFrame(hexToBytes(vector.hex), { direction: vector.direction });
      expect(frame.frameType).toBe(
        vector.name === 'ping abc'
          ? 'PING'
          : vector.name === 'pong abc'
            ? 'PONG'
            : 'DURABLE_STATE_VECTOR',
      );
    }
  });

  it('agrees with the S1 transcription instead of drifting from it', () => {
    // Одно и то же содержимое записано дважды (S1 и conformance), поэтому
    // совпадение проверяется явно: копия не может молча разойтись с оригиналом.
    expect(CONTRACT_FRAME_VECTORS).toEqual(REALTIME_FRAME_VECTORS);
  });
});

describe('yjsSchema (AC1)', () => {
  it('transcribes both empty documents, their bytes and every root line', () => {
    const lines = linesOf('yjsSchema');

    for (const document of YJS_SCHEMA_DOCUMENTS) {
      expect(lines).toContain(`- name: ${document.name}`);
      expect(lines).toContain(`update: "${document.updateHex}"`);
      expect(lines).toContain(`stateVector: "${document.stateVectorHex}"`);

      for (const root of document.roots) {
        expect(lines).toContain(root.yaml);
      }
    }

    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(
      YJS_SCHEMA_DOCUMENTS.length + 1, // два пустых документа и отвергаемый дубль
    );
    expect(lines.filter((line) => line.startsWith('update: '))).toHaveLength(
      YJS_SCHEMA_DOCUMENTS.length,
    );
    expect(lines.filter((line) => line.startsWith('stateVector: '))).toHaveLength(
      YJS_SCHEMA_DOCUMENTS.length,
    );
    // meta и title встречаются в обоих документах, body и items — по одному разу.
    expect(lines.filter((line) => line.startsWith('body: '))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith('items: '))).toHaveLength(1);
  });

  it.each(YJS_SCHEMA_DOCUMENTS)(
    'applies $name to an empty Y.Doc and yields exactly the declared roots',
    (fixture) => {
      const doc = new Y.Doc();

      try {
        Y.applyUpdate(doc, hexToBytes(fixture.updateHex));

        // Пустые `Y.Text`/`Y.XmlFragment`/`Y.Array` не кодируются вовсе, поэтому
        // после применения в документе есть только `meta` — и это ожидаемо:
        // фикстура говорит, что корни рематериализуются помощниками документа.
        expect([...doc.share.keys()]).toEqual(['meta']);

        const shape = readDocumentShape(doc);

        expect(shape).not.toBeNull();
        expect(shape?.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
        expect(shape?.schemaVersion).toBe(fixture.schemaVersion);
        expect(shape?.noteType).toBe(fixture.noteType);

        materializeDocumentRoots(doc, fixture.noteType);

        expect([...doc.share.keys()].sort()).toEqual(
          fixture.roots.map((root) => root.name).sort(),
        );

        expect(doc.getMap('meta').get('schemaVersion')).toBe(fixture.schemaVersion);
        expect(doc.getMap('meta').get('noteType')).toBe(fixture.noteType);
        expect(doc.getText('title')).toBeInstanceOf(Y.Text);
        expect(doc.getText('title').toString()).toBe('');

        if (fixture.noteType === 'TEXT') {
          expect(doc.getXmlFragment('body')).toBeInstanceOf(Y.XmlFragment);
          expect(doc.getXmlFragment('body').length).toBe(0);
        } else {
          expect(doc.getArray('items')).toBeInstanceOf(Y.Array);
          expect(doc.getArray('items').length).toBe(0);
        }

        // State vector после применения — ровно объявленный фикстурой: документ
        // содержит те же операции, что и релизный артефакт.
        expect(bytesToHex(Y.encodeStateVector(doc))).toBe(fixture.stateVectorHex);
      } finally {
        doc.destroy();
      }
    },
  );

  it('agrees with the noteContentBootstrap base64 transcription (AC1)', () => {
    for (const document of YJS_SCHEMA_DOCUMENTS) {
      const empty = EMPTY_DOCUMENTS.find((entry) => entry.fixture === document.name);

      expect(empty, `noteContentBootstrap entry for ${document.name}`).toBeDefined();
      expect(empty?.noteType).toBe(document.noteType);
      expect([...(empty?.roots ?? [])].sort()).toEqual(
        document.roots.map((root) => root.name).sort(),
      );

      const update = Buffer.from(empty?.updateBase64 ?? '', 'base64');
      const stateVector = Buffer.from(empty?.stateVectorBase64 ?? '', 'base64');

      expect(bytesToHex(update)).toBe(document.updateHex);
      expect(bytesToHex(stateVector)).toBe(document.stateVectorHex);
    }
  });

  it('transcribes the duplicate-checklist rejection trace without executing it', () => {
    const lines = linesOf('yjsSchema');

    expect(lines).toContain(`- name: ${DUPLICATE_CHECKLIST_ITEM_TRACE.name}`);
    expect(lines).toContain(`result: ${DUPLICATE_CHECKLIST_ITEM_TRACE.result}`);
    expect(lines).toContain(`atomic: ${String(DUPLICATE_CHECKLIST_ITEM_TRACE.atomic)}`);
    expect(lines).toContain(
      `duplicateItemId: "${DUPLICATE_CHECKLIST_ITEM_TRACE.duplicateItemId}"`,
    );

    // Осознанное сужение: отказ требует валидатора схемы checklist, которого в
    // этом эпике нет. Трасса остаётся открытым вопросом, а не «проверенной»;
    // тест фиксирует именно это, а не изображает исполнение.
    expect(DUPLICATE_CHECKLIST_ITEM_TRACE.result).toBe('DOCUMENT_SCHEMA_INVALID');
    expect(DUPLICATE_CHECKLIST_ITEM_TRACE.executedInThisStory).toBe(false);
  });
});
