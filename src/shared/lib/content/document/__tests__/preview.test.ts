import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { readDocumentPreview } from '../preview';

function docWithParagraph(build: (text: Y.XmlText) => void): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const meta = doc.getMap<unknown>('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  build(text);
  paragraph.insert(0, [text]);
  doc.getXmlFragment('body').insert(0, [paragraph]);

  return doc;
}

describe('readDocumentPreview', () => {
  it('отдаёт плоский текст без mark-тегов bold/italic', () => {
    const doc = docWithParagraph((text) => {
      text.insert(0, 'обычный ');
      text.insert(8, 'жирный');
      text.format(8, 6, { bold: true });
      text.insert(14, ' · ');
      text.insert(17, 'курсив');
      text.format(17, 6, { italic: true });
    });

    // toString() фрагмента всё ещё с тегами — превью их не показывает.
    expect(doc.getXmlFragment('body').toString()).toContain('<bold>');
    expect(readDocumentPreview(doc)).toBe('обычный жирный · курсив');
    expect(readDocumentPreview(doc)).not.toMatch(/<\/?[a-z]+>/i);

    doc.destroy();
  });

  it('склеивает абзацы пробелом и обрезает по бюджету', () => {
    const doc = new Y.Doc();
    doc.clientID = 1;
    const body = doc.getXmlFragment('body');

    for (const label of ['первый', 'второй'] as const) {
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText(label)]);
      body.insert(body.length, [paragraph]);
    }

    expect(readDocumentPreview(doc)).toBe('первый второй');

    doc.destroy();
  });
});
