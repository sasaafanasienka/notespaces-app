/**
 * Guard'ы применения контента (AC4, AC5).
 *
 * Каждый отказ проверяется на **мутированной** фикстуре, а не на выдуманном
 * документе: берутся байты пустого TEXT/CHECKLIST-документа из пинового
 * контракта и меняется ровно одно свойство (`schemaVersion`, `noteType`, номер
 * generation в конверте, набор корней). Так тест доказывает, что отказ вызван
 * именно проверяемым правилом, а не тем, что документ собран иначе.
 *
 * Отдельно закреплено то, чего `Y.Doc` не даёт проверить на границе: класс
 * корня в формате обновления не передаётся (см. `schema.ts`), поэтому
 * «документ вне схемы» определяется набором корней и типом значений в `meta`.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { EMPTY_DOCUMENTS } from '../../../../api/__tests__/contractFixtures';
import { decodeBase64 } from '../../codec/base64';
import { applyNoteContent, type ApplyNoteContentInput } from '../apply';

const TEXT_UPDATE = decodeBase64(EMPTY_DOCUMENTS[0]?.updateBase64 ?? '');
const CHECKLIST_UPDATE = decodeBase64(EMPTY_DOCUMENTS[1]?.updateBase64 ?? '');

/** Конверт, с которым сервер отдаёт пустой документ generation 3. */
const ENVELOPE = { noteGeneration: 3, schemaVersion: 1 } as const;

function baseInput(overrides: Partial<ApplyNoteContentInput> = {}): ApplyNoteContentInput {
  return {
    update: TEXT_UPDATE,
    noteType: 'TEXT',
    noteGeneration: 3,
    content: ENVELOPE,
    ...overrides,
  };
}

/** Собирает документ по сценарию и кодирует полный state update. */
function encodeDocument(build: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  build(doc);

  return Y.encodeStateAsUpdate(doc);
}

describe('applyNoteContent: successful application (AC4, AC5)', () => {
  it('applies the empty TEXT fixture and materializes meta/title/body', () => {
    const applied = applyNoteContent(baseInput());

    expect(applied.ok).toBe(true);

    if (!applied.ok) return;

    expect([...applied.doc.share.keys()].sort()).toEqual(['body', 'meta', 'title']);
    expect(applied.title).toBeNull();
    expect(applied.schemaVersion).toBe(1);
    expect(applied.noteType).toBe('TEXT');
    expect(applied.doc.getMap('meta').get('noteType')).toBe('TEXT');
  });

  it('applies the empty CHECKLIST fixture and materializes meta/title/items', () => {
    const applied = applyNoteContent(
      baseInput({ update: CHECKLIST_UPDATE, noteType: 'CHECKLIST' }),
    );

    expect(applied.ok).toBe(true);

    if (!applied.ok) return;

    expect([...applied.doc.share.keys()].sort()).toEqual(['items', 'meta', 'title']);
    expect(applied.doc.getArray('items').length).toBe(0);
  });

  it('reads and normalizes the title from Y.Text (AD-26)', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, TEXT_UPDATE);
    doc.getText('title').insert(0, '  Купить молоко  ');

    const applied = applyNoteContent(baseInput({ update: Y.encodeStateAsUpdate(doc) }));

    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.title).toBe('Купить молоко');
    }
  });

  it('restores the same title and roots from an encoded snapshot state (AC5)', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, TEXT_UPDATE);
    doc.getText('title').insert(0, 'Заголовок');
    const state = Y.encodeStateAsUpdate(doc);

    const first = applyNoteContent(baseInput({ update: state }));
    const second = applyNoteContent(baseInput({ update: state }));

    expect(first.ok && second.ok).toBe(true);

    if (first.ok && second.ok) {
      expect(first.title).toBe('Заголовок');
      expect(second.title).toBe(first.title);
      expect([...second.doc.share.keys()].sort()).toEqual(
        [...first.doc.share.keys()].sort(),
      );
      expect(Y.encodeStateAsUpdate(second.doc).length).toBeGreaterThan(0);
    }
  });
});

describe('applyNoteContent: rejections without repair (AC4)', () => {
  it('rejects an unsupported schema version inside meta (SCHEMA_UNSUPPORTED)', () => {
    const update = encodeDocument((doc) => {
      Y.applyUpdate(doc, TEXT_UPDATE);
      doc.getMap('meta').set('schemaVersion', 2);
    });

    expect(applyNoteContent(baseInput({ update }))).toEqual({
      ok: false,
      reason: 'SCHEMA_UNSUPPORTED',
    });
  });

  it('rejects an unsupported schema version in the response envelope (SCHEMA_UNSUPPORTED)', () => {
    expect(
      applyNoteContent(
        baseInput({ content: { noteGeneration: 3, schemaVersion: 2 } }),
      ),
    ).toEqual({ ok: false, reason: 'SCHEMA_UNSUPPORTED' });
  });

  it('rejects a note type that differs from the projection (TYPE_MISMATCH)', () => {
    // Пустой CHECKLIST-документ против TEXT-строки проекции.
    expect(applyNoteContent(baseInput({ update: CHECKLIST_UPDATE }))).toEqual({
      ok: false,
      reason: 'TYPE_MISMATCH',
    });
  });

  it('rejects a note type the projection does not know (TYPE_MISMATCH)', () => {
    expect(applyNoteContent(baseInput({ noteType: 'UNSUPPORTED' }))).toEqual({
      ok: false,
      reason: 'TYPE_MISMATCH',
    });
  });

  it('rejects a content generation that differs from the projection (GENERATION_MISMATCH)', () => {
    // AD-35: апдейт generation 4 не применяется к строке generation 3.
    expect(
      applyNoteContent(baseInput({ content: { noteGeneration: 4, schemaVersion: 1 } })),
    ).toEqual({ ok: false, reason: 'GENERATION_MISMATCH' });
  });

  it('rejects a document without meta (DOCUMENT_SCHEMA_INVALID)', () => {
    expect(applyNoteContent(baseInput({ update: new Uint8Array(0) }))).toEqual({
      ok: false,
      reason: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('rejects meta without schemaVersion (DOCUMENT_SCHEMA_INVALID)', () => {
    const update = encodeDocument((doc) => {
      doc.getMap('meta').set('noteType', 'TEXT');
    });

    expect(applyNoteContent(baseInput({ update }))).toEqual({
      ok: false,
      reason: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('rejects a non-numeric schemaVersion (DOCUMENT_SCHEMA_INVALID)', () => {
    const update = encodeDocument((doc) => {
      const schema = doc.getMap('meta');
      schema.set('schemaVersion', '1');
      schema.set('noteType', 'TEXT');
    });

    expect(applyNoteContent(baseInput({ update }))).toEqual({
      ok: false,
      reason: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('does not see an empty extra root: the wire format carries no empty roots', () => {
    // Это не ослабление проверки, а свойство формата: у пустого типа нет
    // операций, поэтому его имя не кодируется. Пустой `items` в TEXT-документе
    // физически неотличим от его отсутствия — ровно поэтому пустые корни и
    // материализуются по `noteType` после применения.
    const update = encodeDocument((doc) => {
      Y.applyUpdate(doc, TEXT_UPDATE);
      doc.getMap('extra');
      doc.getArray('items');
    });

    expect(applyNoteContent(baseInput({ update })).ok).toBe(true);
  });

  it('rejects a document with a root outside the v1 schema (DOCUMENT_SCHEMA_INVALID)', () => {
    const update = encodeDocument((doc) => {
      Y.applyUpdate(doc, TEXT_UPDATE);
      doc.getMap('extra').set('value', 1);
    });

    expect(applyNoteContent(baseInput({ update }))).toEqual({
      ok: false,
      reason: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('rejects a TEXT document that carries a CHECKLIST root (DOCUMENT_SCHEMA_INVALID)', () => {
    const update = encodeDocument((doc) => {
      Y.applyUpdate(doc, TEXT_UPDATE);
      doc.getArray('items').insert(0, ['item']);
    });

    expect(applyNoteContent(baseInput({ update }))).toEqual({
      ok: false,
      reason: 'DOCUMENT_SCHEMA_INVALID',
    });
  });

  it('rejects a CHECKLIST document that carries a TEXT root (DOCUMENT_SCHEMA_INVALID)', () => {
    const update = encodeDocument((doc) => {
      Y.applyUpdate(doc, CHECKLIST_UPDATE);
      doc.getXmlFragment('body').insert(0, [new Y.XmlElement('paragraph')]);
    });

    expect(
      applyNoteContent(baseInput({ update, noteType: 'CHECKLIST' })),
    ).toEqual({ ok: false, reason: 'DOCUMENT_SCHEMA_INVALID' });
  });

  it('rejects undecodable bytes (DOCUMENT_SCHEMA_INVALID)', () => {
    expect(
      applyNoteContent(baseInput({ update: new Uint8Array([0xff, 0xff, 0xff, 0xff]) })),
    ).toEqual({ ok: false, reason: 'DOCUMENT_SCHEMA_INVALID' });
  });
});
