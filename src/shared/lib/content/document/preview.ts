import * as Y from 'yjs';

/**
 * Начало текста заметки — то, что список показывает под заголовком.
 *
 * Обходятся оба типа контента одинаково: и параграф `TEXT`, и пункт `CHECKLIST`
 * хранят текст в `Y.XmlText` внутри `body`. Поэтому функция не ветвится по типу
 * и не знает про чек-лист: она собирает весь видимый текст в порядке документа,
 * схлопывает пробелы и обрезает до бюджета превью.
 *
 * Marks (`bold`/`italic`/…) в превью не нужны: `Y.XmlText.toString()` отдаёт их
 * тегами (`<bold>…</bold>`), а список показывает плоский caption. Берём только
 * `insert` из `toDelta()` — тот же источник marks, что и у редактора.
 *
 * Обрезка здесь, а не в UI: длина превью — это бюджет строки списка, и держать
 * её в компоненте значило бы пересчитывать строку на каждый кадр скролла.
 */
const PREVIEW_LIMIT = 400;

/** Плоский текст `Y.XmlText` без mark-тегов. */
function plainXmlText(node: Y.XmlText): string {
  let out = '';

  for (const op of node.toDelta() as readonly { insert?: unknown }[]) {
    if (typeof op.insert === 'string') {
      out += op.insert;
    }
  }

  return out;
}

export function readDocumentPreview(doc: Y.Doc): string {
  // `getXmlFragment` материализует корень, а превью не должно менять документ:
  // его читают и на пустых документах, где набор корней проверяют тесты.
  if (!doc.share.has('body')) {
    return '';
  }

  const chunks: string[] = [];

  const visit = (node: unknown): void => {
    if (node instanceof Y.XmlText) {
      chunks.push(plainXmlText(node));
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
