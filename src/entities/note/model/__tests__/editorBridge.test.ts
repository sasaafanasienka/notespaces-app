/**
 * Порт моста и восстановление зеркала (E4-S2, AC1, AC3, AC4, AC5; AD-27, AD-43, AD-50).
 *
 * Что доказывается: гейт «только `TEXT` и известная схема», `clientID` зеркала не
 * 1 и не нативный, три правки зеркала доходят до нативного `Y.Doc`, а перезагрузка
 * зеркала восстанавливает тот же текст и те же marks без дублей — источником
 * служит нативный документ, а не кэш WebView.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { EDITOR_MIRROR_ORIGIN } from '@/shared/config';
import {
  createEditorBridgeSession,
  readDocumentSchemaVersion,
  type EditorBridgeSession,
} from '@/shared/lib/content';

import { createEditorBridge, type EditorBridgePort } from '../editorBridge';
import type { NoteSessionEditorDocument } from '../noteSession';

/** Документ заметки схемы v1: `meta`, `title` и один абзац тела. */
function createNoteDocument(noteType = 'TEXT', schemaVersion = 1): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', schemaVersion);
  meta.set('noteType', noteType);

  const body = doc.getXmlFragment('body');
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'первый абзац');
  paragraph.insert(0, [text]);
  body.insert(0, [paragraph]);

  return doc;
}

/** Документ глазами моста: то, что контроллер отдаёт через `readEditorDocument`. */
function toEditorDocument(doc: Y.Doc, noteType = 'TEXT'): NoteSessionEditorDocument {
  return {
    noteType,
    schemaVersion: readDocumentSchemaVersion(doc),
    clientId: doc.clientID,
    readState: () => Y.encodeStateAsUpdate(doc),
    applyMirrorUpdate: (update: Uint8Array) => {
      Y.applyUpdate(doc, update, EDITOR_MIRROR_ORIGIN);

      // Двойник повторяет контракт E4-S4: применение — с исходом, а не `void`.
      return { applied: true as const };
    },
    subscribeUpdates: (listener: (update: Uint8Array) => void) => {
      const handler = (update: Uint8Array, origin: unknown): void => {
        if (origin === EDITOR_MIRROR_ORIGIN) return;

        listener(update);
      };

      doc.on('update', handler);

      return () => {
        doc.off('update', handler);
      };
    },
  };
}

/** Зеркало: свой `Y.Doc`, протокол зеркальной стороны и исходящие сообщения. */
function createMirror(clientId: number): {
  readonly doc: Y.Doc;
  readonly session: EditorBridgeSession;
  readonly outbox: string[];
} {
  const doc = new Y.Doc();
  doc.clientID = clientId;

  const session = createEditorBridgeSession({
    direction: 'mirror',
    clientId,
    readState: () => Y.encodeStateAsUpdate(doc),
    applyState: (bytes: Uint8Array) => {
      Y.applyUpdate(doc, bytes, EDITOR_MIRROR_ORIGIN);
    },
  });

  const outbox: string[] = [];

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === EDITOR_MIRROR_ORIGIN) return;

    outbox.push(...session.encodeUpdate(update));
  });

  return { doc, session, outbox };
}

/** Доставляет все сообщения зеркала порту; возвращает исходы. */
function deliver(port: EditorBridgePort, messages: readonly string[]): string[] {
  return messages.map((message) => port.receive(message).kind);
}

function bodyText(doc: Y.Doc): string {
  return doc.getXmlFragment('body').toString();
}

describe('гейт моста', () => {
  it('не создаёт порт без документа', () => {
    expect(createEditorBridge(null)).toBeNull();
  });

  it('не включает редактор для CHECKLIST', () => {
    const doc = createNoteDocument('CHECKLIST');

    expect(createEditorBridge(toEditorDocument(doc, 'CHECKLIST'))).toBeNull();
    doc.destroy();
  });

  it('не включает редактор при неизвестной схеме', () => {
    const doc = createNoteDocument('TEXT', 2);

    expect(createEditorBridge(toEditorDocument(doc))).toBeNull();
    doc.destroy();
  });

  it('включает редактор для TEXT схемы v1 и назначает clientID зеркалу', () => {
    const doc = createNoteDocument();
    const port = createEditorBridge(toEditorDocument(doc));

    expect(port).not.toBeNull();
    expect(port?.mirrorClientId).not.toBe(1);
    expect(port?.mirrorClientId).not.toBe(doc.clientID);

    doc.destroy();
  });
});

describe('перезагрузка зеркала', () => {
  it('сохраняет три правки и не даёт дублей', () => {
    const nativeDoc = createNoteDocument();
    const port = createEditorBridge(toEditorDocument(nativeDoc));

    expect(port).not.toBeNull();
    if (port === null) return;

    const mirror = createMirror(port.mirrorClientId);

    // Документ приходит зеркалу так же, как в жизни: по просьбе `ready`, чанками.
    const documentOutcomes = port
      .encodeDocument()
      .map((message) => mirror.session.receive(message).kind);

    expect(documentOutcomes.every((kind) => kind !== 'refused')).toBe(true);
    expect(documentOutcomes[documentOutcomes.length - 1]).toBe('applied');
    expect(bodyText(mirror.doc)).toBe(bodyText(nativeDoc));

    // Три правки в зеркале: текст, mark и новый блок.
    const mirrorBody = mirror.doc.getXmlFragment('body');
    const firstBlock = mirrorBody.get(0) as Y.XmlElement;
    const firstText = firstBlock.get(0) as Y.XmlText;

    firstText.insert(firstText.length, '!');
    firstText.format(0, 6, { bold: true });

    const heading = new Y.XmlElement('heading');
    (heading as unknown as Y.XmlElement<{ level: number }>).setAttribute('level', 1);
    const headingText = new Y.XmlText();
    headingText.insert(0, 'заголовок');
    heading.insert(0, [headingText]);
    mirrorBody.insert(mirrorBody.length, [heading]);

    expect(mirror.outbox.length).toBeGreaterThan(0);
    expect(deliver(port, mirror.outbox).every((kind) => kind !== 'refused')).toBe(true);
    mirror.outbox.length = 0;

    // Нативный документ — владелец: правки зеркала в нём есть (AC4, AC6).
    // `toString()` фрагмента отдаёт разметку, поэтому mark виден как тег.
    expect(bodyText(nativeDoc)).toContain('<bold>первый</bold>');
    expect(bodyText(nativeDoc)).toContain('абзац!');
    expect(bodyText(nativeDoc)).toContain('заголовок');
    expect(nativeDoc.getXmlFragment('body').length).toBe(2);

    // Перезагрузка: новое зеркало с тем же clientID, состояние — из нативного документа.
    const reloaded = createMirror(port.mirrorClientId);

    for (const message of port.encodeDocument()) reloaded.session.receive(message);

    expect(bodyText(reloaded.doc)).toBe(bodyText(nativeDoc));
    expect(reloaded.doc.getXmlFragment('body').length).toBe(2);

    // Дублей mark'ей нет: у первого абзаца ровно один bold-прогон и один текст.
    const reloadedBody = reloaded.doc.getXmlFragment('body');
    const reloadedFirst = reloadedBody.get(0) as Y.XmlElement;
    const reloadedText = reloadedFirst.get(0) as Y.XmlText;
    const runs = reloadedText.toDelta() as readonly {
      readonly insert: unknown;
      readonly attributes?: Record<string, unknown>;
    }[];

    expect(reloadedText.toString()).toBe('<bold>первый</bold> абзац!');
    expect(runs.filter((run) => run.attributes?.bold !== undefined)).toHaveLength(1);
    expect(runs.filter((run) => run.attributes?.bold !== undefined)[0]?.insert).toBe('первый');

    nativeDoc.destroy();
    mirror.doc.destroy();
    reloaded.doc.destroy();
  });

  it('отдаёт живое обновление нативного документа и не возвращает эхо зеркала', () => {
    const nativeDoc = createNoteDocument();
    const port = createEditorBridge(toEditorDocument(nativeDoc));

    expect(port).not.toBeNull();
    if (port === null) return;

    const mirror = createMirror(port.mirrorClientId);
    const delivered: string[] = [];
    const unsubscribe = port.observe((messages) => {
      delivered.push(...messages);
    });

    for (const message of port.encodeDocument()) mirror.session.receive(message);

    // Входящая правка «из сети» на нативной стороне должна уехать в зеркало.
    const nativeBody = nativeDoc.getXmlFragment('body');
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'с сервера');
    paragraph.insert(0, [text]);
    nativeBody.insert(nativeBody.length, [paragraph]);

    expect(delivered.length).toBeGreaterThan(1);

    for (const message of delivered) mirror.session.receive(message);

    expect(bodyText(mirror.doc)).toContain('с сервера');
    delivered.length = 0;

    // Правка зеркала уходит в нативный документ и не возвращается обратно.
    const mirrorBody = mirror.doc.getXmlFragment('body');
    const mirrorFirst = mirrorBody.get(0) as Y.XmlElement;
    const mirrorText = mirrorFirst.get(0) as Y.XmlText;

    mirrorText.insert(0, '?');

    const echoed = [...mirror.outbox];
    mirror.outbox.length = 0;

    for (const message of echoed) port.receive(message);

    expect(bodyText(nativeDoc)).toContain('?');
    expect(delivered.length).toBe(0);

    unsubscribe();
    nativeDoc.destroy();
    mirror.doc.destroy();
  });

  it('не меняет документ, когда зеркало присылает мусор', () => {
    const nativeDoc = createNoteDocument();
    const port = createEditorBridge(toEditorDocument(nativeDoc));

    expect(port).not.toBeNull();
    if (port === null) return;

    const before = Array.from(Y.encodeStateAsUpdate(nativeDoc));

    for (const raw of [
      JSON.stringify({ v: 2, type: 'update', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'document', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'update', b64: 'AB' }),
      'not json',
    ]) {
      const result = port.receive(raw);

      expect(result.kind).toBe('refused');
    }

    expect(Array.from(Y.encodeStateAsUpdate(nativeDoc))).toEqual(before);

    nativeDoc.destroy();
  });
});
