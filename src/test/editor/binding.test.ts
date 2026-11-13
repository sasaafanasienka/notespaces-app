/**
 * Отображение `Y.XmlFragment('body')` ↔ ProseMirror (E4-S1, AC1, AC2).
 *
 * AC1: документ схемы v1 проходит туда и обратно без потерь — порядок блоков,
 * текст и набор marks сохраняются, `blocks.length` совпадает с
 * `fragment.length`, а marks в Yjs остаются в контрактной форме `true`.
 * AC2: узел вне схемы v1 не создаётся, не бросает и не теряет текст — и не
 * мутирует исходный документ.
 */

import { describe, expect, it } from 'vitest';
import { prosemirrorToYXmlFragment } from 'y-prosemirror';
import * as Y from 'yjs';

import {
  canonicalizeEditorMarks,
  createEditorDocument,
  readEditorDoc,
  readTitle,
  replaceTitle,
  seedEditorDocument,
  writeEditorDoc,
} from '../../../editor-web/src/binding';
import { EDITOR_BODY_ROOT, EDITOR_META_ROOT, EDITOR_TITLE_ROOT } from '../../../editor-web/src/schema';

import { collectTypes, createBodyDoc, headingLevels, snapshotFragment } from './helpers';

describe('round-trip схемы v1', () => {
  const blocks = [
    { kind: 'heading', level: 1, runs: [{ text: 'Заголовок' }] },
    { kind: 'paragraph', runs: [{ text: 'обычный ' }, { text: 'жирный', marks: ['bold'] }] },
    { kind: 'heading', level: 2, runs: [{ text: 'Раздел' }] },
    {
      kind: 'paragraph',
      runs: [
        { text: 'a', marks: ['bold'] },
        { text: 'b', marks: ['italic'] },
        { text: 'c', marks: ['underline'] },
        { text: 'd', marks: ['strike'] },
        { text: 'e', marks: ['bold', 'italic', 'underline', 'strike'] },
      ],
    },
  ] as const;

  it('читает блоки, текст и marks в ProseMirror', () => {
    const { fragment } = createBodyDoc(blocks);
    const doc = readEditorDoc(fragment);

    expect(doc.childCount).toBe(blocks.length);
    expect(doc.child(0).type.name).toBe('heading');
    expect(doc.child(0).attrs.level).toBe(1);
    expect(doc.child(0).textContent).toBe('Заголовок');
    expect(doc.child(1).textContent).toBe('обычный жирный');
    expect(doc.child(1).child(1).marks.map((mark) => mark.type.name)).toEqual(['bold']);
    expect(collectTypes(doc).nodes).toEqual(['doc', 'heading', 'paragraph', 'text']);
    expect(collectTypes(doc).marks).toEqual(['bold', 'italic', 'strike', 'underline']);
    expect(headingLevels(doc)).toEqual([1, 2]);
  });

  it('возвращает туда и обратно те же блоки, текст и marks', () => {
    const { fragment } = createBodyDoc(blocks);
    const before = snapshotFragment(fragment);

    const target = new Y.Doc().getXmlFragment(EDITOR_BODY_ROOT);
    writeEditorDoc(target, readEditorDoc(fragment));

    expect(snapshotFragment(target)).toEqual(before);
    expect(target.length).toBe(fragment.length);
  });

  it('пишет marks в контрактной форме true, а не объектом', () => {
    const target = new Y.Doc().getXmlFragment(EDITOR_BODY_ROOT);
    const { fragment } = createBodyDoc(blocks);

    writeEditorDoc(target, readEditorDoc(fragment));

    const attributes = snapshotFragment(target).flatMap((block) => block.runs.map((run) => run.attributes));
    expect(attributes.every((value) => Object.values(value).every((mark) => mark === true))).toBe(true);
    expect(attributes.some((value) => value.bold === true)).toBe(true);
  });

  it('идемпотентен: повторное чтение даёт тот же документ', () => {
    const { fragment } = createBodyDoc(blocks);
    const first = readEditorDoc(fragment);
    const target = new Y.Doc().getXmlFragment(EDITOR_BODY_ROOT);
    writeEditorDoc(target, first);

    expect(readEditorDoc(target).toJSON()).toEqual(first.toJSON());
  });

  it('канонизирует marks после записи самого y-prosemirror', () => {
    const { fragment } = createBodyDoc([
      { kind: 'paragraph', runs: [{ text: 'жирный', marks: ['bold'] }] },
    ]);
    const pmDoc = readEditorDoc(fragment);
    const live = new Y.Doc().getXmlFragment(EDITOR_BODY_ROOT);

    // Так пишет живой ySyncPlugin: mark-атрибут равен `mark.attrs`, то есть `{}`.
    prosemirrorToYXmlFragment(pmDoc, live);
    expect(snapshotFragment(live)[0]?.runs[0]?.attributes.bold).toEqual({});

    canonicalizeEditorMarks(live);
    expect(snapshotFragment(live)[0]?.runs[0]?.attributes.bold).toBe(true);

    // Второй проход ничего не меняет: наблюдатели не зациклятся.
    const before = snapshotFragment(live);
    canonicalizeEditorMarks(live);
    expect(snapshotFragment(live)).toEqual(before);
  });

  it('сохраняет блоки без текста: длина фрагмента не меняется', () => {
    const { fragment } = createBodyDoc([{ kind: 'paragraph', runs: [] }]);
    const doc = readEditorDoc(fragment);

    expect(doc.childCount).toBe(1);
    expect(doc.child(0).type.name).toBe('paragraph');
    expect(doc.child(0).textContent).toBe('');
    expect(fragment.length).toBe(1);
  });
});

describe('узлы вне схемы v1', () => {
  function readWith(child: Y.XmlElement): {
    readonly doc: ReturnType<typeof readEditorDoc>;
    readonly before: ReturnType<typeof snapshotFragment>;
    readonly after: ReturnType<typeof snapshotFragment>;
    readonly fragment: Y.XmlFragment;
  } {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(EDITOR_BODY_ROOT);

    doc.transact(() => fragment.insert(0, [child]));

    const before = snapshotFragment(fragment);
    const pmDoc = readEditorDoc(fragment);

    return { doc: pmDoc, before, after: snapshotFragment(fragment), fragment };
  }

  function paragraphWith(text: string, attributes?: Record<string, unknown>): Y.XmlElement {
    const paragraph = new Y.XmlElement('paragraph');
    const ytext = new Y.XmlText();
    ytext.applyDelta([{ insert: text, ...(attributes === undefined ? {} : { attributes }) }]);
    paragraph.insert(0, [ytext]);

    return paragraph;
  }

  it('неизвестный элемент показывается параграфом с текстом', () => {
    const blockquote = new Y.XmlElement('blockquote');
    const ytext = new Y.XmlText();
    ytext.applyDelta([{ insert: 'цитата' }]);
    blockquote.insert(0, [ytext]);

    const { doc, before, after } = readWith(blockquote);

    expect(doc.textContent).toBe('цитата');
    expect(doc.child(0).type.name).toBe('paragraph');
    expect(collectTypes(doc).nodes).toEqual(['doc', 'paragraph', 'text']);
    expect(after).toEqual(before);
  });

  it('вложенный элемент внутри параграфа не теряет текст', () => {
    const paragraph = new Y.XmlElement('paragraph');
    const nested = new Y.XmlElement('strong');
    const ytext = new Y.XmlText();
    ytext.applyDelta([{ insert: 'вложенный' }]);
    nested.insert(0, [ytext]);
    paragraph.insert(0, [nested]);

    const { doc, before, after } = readWith(paragraph);

    expect(doc.textContent).toBe('вложенный');
    expect(collectTypes(doc).marks).toEqual([]);
    expect(after).toEqual(before);
  });

  it('heading с level 3 не создаётся, текст сохраняется', () => {
    const heading = new Y.XmlElement('heading') as unknown as Y.XmlElement<{ level: number }>;
    heading.setAttribute('level', 3);
    const ytext = new Y.XmlText();
    ytext.applyDelta([{ insert: 'третий уровень' }]);
    heading.insert(0, [ytext]);

    const { doc, before, after } = readWith(heading as unknown as Y.XmlElement);

    expect(doc.textContent).toBe('третий уровень');
    expect(headingLevels(doc)).toEqual([]);
    expect(doc.child(0).type.name).toBe('paragraph');
    expect(after).toEqual(before);
  });

  it('чужой mark выбрасывается, текст остаётся текстом', () => {
    const { doc, before, after } = readWith(paragraphWith('помеченный', { weird: true }));

    expect(doc.textContent).toBe('помеченный');
    expect(collectTypes(doc).marks).toEqual([]);
    expect(after).toEqual(before);
  });

  it('mark со значением false не включается', () => {
    const { doc } = readWith(paragraphWith('выключенный', { bold: false }));

    expect(doc.textContent).toBe('выключенный');
    expect(collectTypes(doc).marks).toEqual([]);
  });

  it('текст прямо во фрагменте становится параграфом', () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(EDITOR_BODY_ROOT);
    const loose = new Y.XmlText();
    loose.applyDelta([{ insert: 'свободный текст' }]);
    doc.transact(() => fragment.insert(0, [loose]));

    const pmDoc = readEditorDoc(fragment);

    expect(pmDoc.textContent).toBe('свободный текст');
    expect(pmDoc.childCount).toBe(1);
  });

  it('пустой фрагмент даёт один пустой параграф', () => {
    const doc = readEditorDoc(new Y.Doc().getXmlFragment(EDITOR_BODY_ROOT));

    expect(doc.childCount).toBe(1);
    expect(doc.child(0).textContent).toBe('');
  });
});

describe('заголовок и корни зеркала', () => {
  it('достраивает meta, title и пустой параграф', () => {
    const doc = new Y.Doc();
    seedEditorDocument(doc);

    expect(doc.getMap(EDITOR_META_ROOT).get('schemaVersion')).toBe(1);
    expect(doc.getMap(EDITOR_META_ROOT).get('noteType')).toBe('TEXT');
    expect(doc.getText(EDITOR_TITLE_ROOT).toString()).toBe('');
    expect(doc.getXmlFragment(EDITOR_BODY_ROOT).length).toBe(1);
  });

  it('не перезаписывает существующие значения', () => {
    const doc = createEditorDocument();
    doc.transact(() => {
      doc.getMap(EDITOR_META_ROOT).set('schemaVersion', 1);
      doc.getText(EDITOR_TITLE_ROOT).insert(0, 'Мой заголовок');
    });

    seedEditorDocument(doc);

    expect(doc.getText(EDITOR_TITLE_ROOT).toString()).toBe('Мой заголовок');
    expect(doc.getXmlFragment(EDITOR_BODY_ROOT).length).toBe(1);
  });

  it('читает и заменяет заголовок в Y.Text', () => {
    const doc = createEditorDocument();
    const title = doc.getText(EDITOR_TITLE_ROOT);

    expect(readTitle(title)).toBe('');

    replaceTitle(title, 'Заголовок');
    expect(readTitle(title)).toBe('Заголовок');

    replaceTitle(title, 'Другой');
    expect(readTitle(title)).toBe('Другой');

    replaceTitle(title, '');
    expect(readTitle(title)).toBe('');
  });
});
