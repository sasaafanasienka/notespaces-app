import * as Y from 'yjs';

/**
 * Начало текста заметки — то, что список показывает второй строкой.
 *
 * Обходятся оба типа контента одинаково: и параграф `TEXT`, и пункт `CHECKLIST`
 * хранят текст в `Y.XmlText` внутри `body`. Поэтому функция не ветвится по типу
 * и не знает про чек-лист: она собирает весь видимый текст в порядке документа,
 * схлопывает пробелы и обрезает до одной строки превью.
 *
 * Обрезка здесь, а не в UI: длина превью — это бюджет строки списка, и держать
 * её в компоненте значило бы пересчитывать строку на каждый кадр скролла.
 */
const PREVIEW_LIMIT = 160;

export function readDocumentPreview(doc: Y.Doc): string {
  // `getXmlFragment` материализует корень, а превью не должно менять документ:
  // его читают и на пустых документах, где набор корней проверяют тесты.
  if (!doc.share.has('body')) {
    return '';
  }

  const chunks: string[] = [];

  const visit = (node: unknown): void => {
    if (node instanceof Y.XmlText) {
      chunks.push(node.toString());
      return;
    }

    if (node instanceof Y.XmlElement) {
      for (const child of node.toArray()) {
        visit(child);
      }

      // Блоки разделяются пробелом: в превью переносы не нужны, но склейка
      // «конец абзацаначало следующего» читалась бы как опечатка.
      chunks.push(' ');
    }
  };

  for (const child of doc.getXmlFragment('body').toArray()) {
    visit(child);
  }

  const text = chunks.join('').replace(/\s+/g, ' ').trim();

  if (text.length <= PREVIEW_LIMIT) {
    return text;
  }

  return `${text.slice(0, PREVIEW_LIMIT).trimEnd()}…`;
}
