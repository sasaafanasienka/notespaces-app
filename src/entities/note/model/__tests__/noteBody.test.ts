/**
 * Тесты чистого ядра разбора тела (E3-S6, AC3, AC4).
 *
 * Рендерера в стеке нет (инвариант 3), поэтому весь разбор `Y.XmlFragment`
 * проверяется на настоящих тестовых документах Yjs (AD-43: только тестовые
 * документы). Ни сети, ни таймеров, ни React.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  EMPTY_NOTE_BODY,
  NOTE_BODY_ROOT,
  NOTE_TITLE_ROOT,
  readNoteBody,
  readNoteTitle,
} from '../noteBody';

/** Создаёт документ с телом, собранным в одной транзакции. */
function withBody(build: (fragment: Y.XmlFragment) => void): Y.Doc {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(NOTE_BODY_ROOT);

  doc.transact(() => {
    build(fragment);
  });

  return doc;
}

/** Параграф из простого текста. */
function paragraph(text: string): Y.XmlElement {
  const element = new Y.XmlElement('paragraph');
  const content = new Y.XmlText();
  content.insert(0, text);
  element.insert(0, [content]);

  return element;
}

/** Параграф из дельты (marks приходят атрибутами `Y.XmlText`). */
function richParagraph(inserts: readonly { text: string; attributes?: Record<string, unknown> }[]): Y.XmlElement {
  const element = new Y.XmlElement('paragraph');
  const content = new Y.XmlText();
  let offset = 0;

  for (const { text, attributes } of inserts) {
    // Смещение считается вручную: читать `content.length` до интеграции в
    // документ нельзя («Invalid access: Add Yjs type to a document»).
    content.insert(offset, text, attributes);
    offset += text.length;
  }

  element.insert(0, [content]);

  return element;
}

/** Заголовок с уровнем (атрибут может быть числом — так пишет редактор). */
function heading(level: number | string, text: string): Y.XmlElement {
  const element = new Y.XmlElement('heading');
  const content = new Y.XmlText();
  content.insert(0, text);
  element.insert(0, [content]);
  element.setAttribute('level', level as never);

  return element;
}

describe('readNoteBody', () => {
  it('разбирает параграфы и заголовки H1/H2', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [heading(1, 'Заголовок'), paragraph('Первый'), heading(2, 'Подзаголовок'), paragraph('Второй')]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.warnings).toEqual([]);
    expect(body.blocks.map((block) => block.kind)).toEqual(['heading', 'paragraph', 'heading', 'paragraph']);
    expect(body.blocks[0]).toMatchObject({ kind: 'heading', level: 1 });
    expect(body.blocks[2]).toMatchObject({ kind: 'heading', level: 2 });
    expect(body.blocks[1]?.spans.map((span) => span.text)).toEqual(['Первый']);
  });

  it('читает marks bold/italic/underline/strike из дельты', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [
        richParagraph([
          { text: 'обычный ' },
          { text: 'жирный', attributes: { bold: true } },
          { text: ' и ', attributes: {} },
          { text: 'курсив', attributes: { italic: true } },
          { text: 'подчёркнутый', attributes: { underline: true } },
          { text: 'зачёркнутый', attributes: { strike: true } },
          { text: 'жирный курсив', attributes: { bold: true, italic: true } },
        ]),
      ]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));
    const spans = body.blocks[0]?.spans ?? [];

    expect(spans[0]).toEqual({ text: 'обычный ', marks: [] });
    expect(spans[1]).toEqual({ text: 'жирный', marks: ['bold'] });
    expect(spans[3]).toEqual({ text: 'курсив', marks: ['italic'] });
    expect(spans[4]).toEqual({ text: 'подчёркнутый', marks: ['underline'] });
    expect(spans[5]).toEqual({ text: 'зачёркнутый', marks: ['strike'] });
    // Порядок marks фиксирован `NOTE_TEXT_MARKS`, а не порядком атрибутов.
    expect(spans[6]).toEqual({ text: 'жирный курсив', marks: ['bold', 'italic'] });
  });

  it('число блоков равно длине фрагмента', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [paragraph('a'), paragraph('b'), paragraph('c')]);
    });
    const fragment = doc.getXmlFragment(NOTE_BODY_ROOT);

    expect(fragment.length).toBe(3);
    expect(readNoteBody(fragment).blocks).toHaveLength(3);
  });

  it('неизвестный элемент рендерится параграфом и даёт типизированное предупреждение', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [paragraph('до')]);

      const weird = new Y.XmlElement('weird');
      const text = new Y.XmlText();
      text.insert(0, 'текст неизвестного элемента');
      weird.insert(0, [text]);
      fragment.insert(1, [weird]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    // Ни одного throw: экран получил параграф и предупреждение (AC4).
    expect(body.blocks).toHaveLength(2);
    expect(body.blocks[1]).toMatchObject({ kind: 'paragraph' });
    expect(body.blocks[1]?.spans.map((span) => span.text)).toEqual(['текст неизвестного элемента']);
    expect(body.warnings).toEqual([{ code: 'unknown-element', detail: 'weird' }]);
  });

  it('заголовок с уровнем вне 1/2 показывается параграфом с предупреждением', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [heading(3, 'Третий уровень')]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]).toMatchObject({ kind: 'paragraph' });
    expect(body.warnings).toEqual([{ code: 'unknown-heading-level', detail: '3' }]);
  });

  it('заголовок без атрибута level — тоже параграф, а не H0', () => {
    const doc = withBody((fragment) => {
      const element = new Y.XmlElement('heading');
      const content = new Y.XmlText();
      content.insert(0, 'Без уровня');
      element.insert(0, [content]);
      fragment.insert(0, [element]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]).toMatchObject({ kind: 'paragraph' });
    expect(body.warnings).toEqual([{ code: 'unknown-heading-level', detail: 'missing' }]);
  });

  it('неизвестный атрибут не теряет текст и помечается предупреждением', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [richParagraph([{ text: 'текст', attributes: { highlight: 'yellow' } }])]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]?.spans).toEqual([{ text: 'текст', marks: [] }]);
    expect(body.warnings).toEqual([{ code: 'unknown-attribute', detail: 'highlight' }]);
  });

  it('текст прямо во фрагменте показывается параграфом', () => {
    const doc = withBody((fragment) => {
      const text = new Y.XmlText();
      text.insert(0, 'голый текст');
      fragment.insert(0, [text]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]?.spans.map((span) => span.text)).toEqual(['голый текст']);
    expect(body.warnings[0]?.code).toBe('unexpected-text');
  });

  it('вложенный неизвестный элемент сохраняется текстом', () => {
    const doc = withBody((fragment) => {
      const paragraphElement = new Y.XmlElement('paragraph');
      const text = new Y.XmlText();
      text.insert(0, 'начало ');
      const nested = new Y.XmlElement('mark');
      const nestedText = new Y.XmlText();
      nestedText.insert(0, 'вложенное');
      nested.insert(0, [nestedText]);
      paragraphElement.insert(0, [text, nested]);
      fragment.insert(0, [paragraphElement]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]?.spans.map((span) => span.text)).toEqual(['начало ', 'вложенное']);
    expect(body.warnings).toContainEqual({ code: 'unknown-element', detail: 'mark' });
  });

  it('embed в дельте пропускается, остальной текст остаётся', () => {
    const doc = withBody((fragment) => {
      const element = new Y.XmlElement('paragraph');
      const content = new Y.XmlText();
      content.insert(0, { image: 'asset' } as never);
      // Embed занимает одну «позицию», поэтому текст идёт за ним с offset 1.
      content.insert(1, 'после вложения');
      element.insert(0, [content]);
      fragment.insert(0, [element]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]?.spans.map((span) => span.text)).toEqual(['после вложения']);
    expect(body.warnings[0]?.code).toBe('unsupported-insert');
  });

  it('пустой параграф даёт блок без текста, а не пропадает', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [new Y.XmlElement('paragraph')]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0]?.spans).toEqual([]);
    expect(body.warnings).toEqual([]);
  });

  it('пустой фрагмент — пустое тело без предупреждений', () => {
    const doc = new Y.Doc();
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body).toEqual(EMPTY_NOTE_BODY);
  });
});

describe('readNoteTitle', () => {
  it('читает заголовок из Y.Text, а не из колонки проекции', () => {
    const doc = new Y.Doc();
    doc.getText(NOTE_TITLE_ROOT).insert(0, 'staging hitl');

    expect(readNoteTitle(doc)).toBe('staging hitl');
  });

  it('пустой заголовок — пустая строка (скрывает вид экрана, AC3)', () => {
    const doc = new Y.Doc();

    expect(readNoteTitle(doc)).toBe('');
  });

  it('живой апдейт заголовка виден сразу после применения', () => {
    const source = new Y.Doc();
    source.getText(NOTE_TITLE_ROOT).insert(0, 'до');

    const target = new Y.Doc();
    Y.applyUpdate(target, Y.encodeStateAsUpdate(source));
    expect(readNoteTitle(target)).toBe('до');

    source.getText(NOTE_TITLE_ROOT).insert(2, ' и после');
    Y.applyUpdate(target, Y.encodeStateAsUpdate(source, Y.encodeStateVector(target)));

    expect(readNoteTitle(target)).toBe('до и после');
  });
});

describe('readNoteBody: узлы вне схемы (AC4)', () => {
  it('узел без текста (hook) не роняет разбор и остаётся блоком', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [new Y.XmlHook('h') as unknown as Y.XmlElement]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    // Один блок на ребёнка (AC4): узел без текста не исчезает из счёта.
    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0]?.spans).toEqual([]);
    expect(body.warnings).toEqual([{ code: 'unsupported-child', detail: 'YXmlHook' }]);
  });

  it('marks с ложными значениями не включаются', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [
        richParagraph([
          { text: 'текст', attributes: { bold: false, italic: 0, underline: 'true' } },
        ]),
      ]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]?.spans[0]).toEqual({ text: 'текст', marks: ['underline'] });
  });

  it('уровень заголовка строкой "1" распознаётся как H1', () => {
    const doc = withBody((fragment) => {
      fragment.insert(0, [heading('1', 'Строковый уровень')]);
    });
    const body = readNoteBody(doc.getXmlFragment(NOTE_BODY_ROOT));

    expect(body.blocks[0]).toMatchObject({ kind: 'heading', level: 1 });
  });
});
