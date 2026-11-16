/**
 * Правило заголовка чек-листа и единая точка «какой заголовок у документа»
 * (E9-S4, AC1, AC3, AC4; AD-26, AD-38, AD-43, AD-47).
 *
 * Что доказывается:
 * - приоритет AC1: ручной `Y.Text('title')` после `trim` → первый непустой пункт
 *   после `trim` → `null` (а не пустая строка);
 * - `TEXT` не переписан: заголовок по-прежнему считается только из `title`;
 * - правило **не** пишет в документ: байты те же, корни не материализуются;
 * - документ вне схемы v1 и неизвестная `schemaVersion` дают `undefined` —
 *   «не пересчитывать», а не исключение и не выдуманное значение (AD-38, AD-43).
 *
 * Настоящий `Y.Doc`, без сети и без рендерера.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { insertItem } from '../../checklist/write';
import { deriveChecklistTitle } from '../checklistTitle';
import { CHECKLIST_ROOT, DOCUMENT_SCHEMA_VERSION, META_ROOT, TITLE_ROOT } from '../schema';
import { resolveNoteTitle } from '../title';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';

interface ChecklistOptions {
  /** Ручной `Y.Text('title')`; `undefined` — корня нет вовсе. */
  readonly manualTitle?: string;
  /** Тексты пунктов; `undefined` — корня `items` нет вовсе. */
  readonly items?: readonly string[];
  /** `meta.schemaVersion`; по умолчанию — `DOCUMENT_SCHEMA_VERSION`. */
  readonly schemaVersion?: number;
}

/** Документ `CHECKLIST` схемы v1: `meta` + (ручной `title`) + (пункты). */
function checklistDocument(options: ChecklistOptions = {}): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', options.schemaVersion ?? DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'CHECKLIST');

  if (options.manualTitle !== undefined) {
    doc.getText(TITLE_ROOT).insert(0, options.manualTitle);
  }

  if (options.items !== undefined) {
    const items = doc.getArray<unknown>(CHECKLIST_ROOT);
    const ids = [ITEM_A, ITEM_B, ITEM_C];

    doc.transact(() => {
      options.items?.forEach((text, index) => {
        insertItem(items, { id: ids[index], text });
      });
    });
  }

  return doc;
}

/** Документ `TEXT` схемы v1: `meta` + `title` + пустой `body`. */
function textDocument(title: string): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'TEXT');
  doc.getText(TITLE_ROOT).insert(0, title);
  doc.getXmlFragment('body');

  return doc;
}

/** Байты документа: доказательство, что чтение заголовка ничего не изменило. */
function bytes(doc: Y.Doc): readonly number[] {
  return Array.from(Y.encodeStateAsUpdate(doc));
}

describe('deriveChecklistTitle: правило AC1', () => {
  it('ручной заголовок авторитетнее первого пункта и нормализуется `trim`', () => {
    expect(
      deriveChecklistTitle({
        manualTitle: '  Покупки  ',
        items: [{ text: '' }, { text: 'хлеб' }],
      }),
    ).toBe('Покупки');
  });

  it('без ручного заголовка берётся первый непустой пункт после `trim`', () => {
    expect(
      deriveChecklistTitle({
        manualTitle: '',
        items: [{ text: '' }, { text: '  хлеб  ' }, { text: 'молоко' }],
      }),
    ).toBe('хлеб');
  });

  it('ручной заголовок из одних пробелов не считается заголовком', () => {
    expect(
      deriveChecklistTitle({ manualTitle: '   ', items: [{ text: 'молоко' }] }),
    ).toBe('молоко');
  });

  it('все пункты пустые или их нет — `null`, а не пустая строка', () => {
    expect(
      deriveChecklistTitle({
        manualTitle: '',
        items: [{ text: '' }, { text: '   ' }],
      }),
    ).toBeNull();
    expect(deriveChecklistTitle({ manualTitle: '', items: [] })).toBeNull();
  });

  it('внутренние пробелы и переводы строк не трогаются: это текст пользователя', () => {
    expect(
      deriveChecklistTitle({
        manualTitle: '',
        items: [{ text: '  два  слова\nи строка  ' }],
      }),
    ).toBe('два  слова\nи строка');
  });
});

describe('resolveNoteTitle: единая точка (AC1, AC4)', () => {
  it('у `CHECKLIST` ручной заголовок побеждает пункты', () => {
    const doc = checklistDocument({
      manualTitle: '  Покупки  ',
      items: ['', 'хлеб'],
    });

    expect(resolveNoteTitle(doc)).toBe('Покупки');
  });

  it('у `CHECKLIST` без ручного заголовка заголовок — первый непустой пункт', () => {
    const doc = checklistDocument({ items: ['', '  хлеб  ', 'молоко'] });

    expect(resolveNoteTitle(doc)).toBe('хлеб');
  });

  it('у `CHECKLIST` со всеми пустыми пунктами — `null` (плейсхолдер, AD-47)', () => {
    expect(resolveNoteTitle(checklistDocument({ items: ['', '  '] }))).toBeNull();
    expect(resolveNoteTitle(checklistDocument({ items: [] }))).toBeNull();
  });

  it('`TEXT` не переписан: заголовок только из `Y.Text("title")`, с тем же `trim`', () => {
    expect(resolveNoteTitle(textDocument('  Заголовок  '))).toBe('Заголовок');
    expect(resolveNoteTitle(textDocument('   '))).toBeNull();
    expect(resolveNoteTitle(new Y.Doc())).toBeNull();
  });

  it('правило не пишет в документ: байты те же, а корни `title`/`items` не создаются', () => {
    const doc = checklistDocument({ items: ['хлеб'] });
    const before = bytes(doc);

    expect(resolveNoteTitle(doc)).toBe('хлеб');
    expect(bytes(doc)).toEqual(before);

    const bare = checklistDocument();
    const bareBefore = bytes(bare);

    expect(bare.share.has(TITLE_ROOT)).toBe(false);

    expect(resolveNoteTitle(bare)).toBeNull();
    expect(bare.share.has(TITLE_ROOT)).toBe(false);
    expect(bare.share.has(CHECKLIST_ROOT)).toBe(false);
    expect(bytes(bare)).toEqual(bareBefore);
  });

  it('пункт со строковым `text` — `undefined`, а не исключение и не пустая строка', () => {
    const doc = checklistDocument();
    doc.transact(() => {
      const item = new Y.Map<unknown>();
      item.set('id', ITEM_A);
      item.set('text', 'строка, а не Y.Text');
      item.set('checked', false);
      doc.getArray<unknown>(CHECKLIST_ROOT).push([item]);
    });

    expect(resolveNoteTitle(doc)).toBeUndefined();
  });

  it('неизвестное поле пункта и дубликат `id` — тоже `undefined`', () => {
    const unknownField = checklistDocument({ items: ['хлеб'] });
    const [entry] = unknownField.getArray<unknown>(CHECKLIST_ROOT).toArray();

    (entry as Y.Map<unknown>).set('extra', true);

    expect(resolveNoteTitle(unknownField)).toBeUndefined();

    const duplicate = checklistDocument();
    const items = duplicate.getArray<unknown>(CHECKLIST_ROOT);

    duplicate.transact(() => {
      insertItem(items, { id: ITEM_A, text: 'первый' });
      // Второй пункт с тем же `id` — документ вне схемы (контракт запрещает
      // переиспользование `id`); пишем мимо `insertItem`, который бы отказал.
      const item = new Y.Map<unknown>();
      item.set('id', ITEM_A);
      item.set('text', new Y.Text());
      item.set('checked', false);
      items.push([item]);
    });

    expect(resolveNoteTitle(duplicate)).toBeUndefined();
  });

  it('чтение не подчинено схеме: `schemaVersion` не решает, что показать (решает писатель)', () => {
    const doc = checklistDocument({
      manualTitle: 'Ручной',
      items: ['хлеб'],
      schemaVersion: DOCUMENT_SCHEMA_VERSION + 1,
    });

    // «Не пересчитывать» — политика писателя `notes.title` (AD-35, AC4), а не
    // чтения: экран обязан показать то, что удалось прочитать (AD-55, E4).
    expect(resolveNoteTitle(doc)).toBe('Ручной');
  });

  it('посторонний корень не мешает чтению; байты при этом не меняются', () => {
    const doc = checklistDocument({ items: ['хлеб'] });
    const before = bytes(doc);

    doc.getMap('extra');

    expect(resolveNoteTitle(doc)).toBe('хлеб');
    expect(bytes(doc)).toEqual(before);
  });

  it('ручной заголовок не теряется из-за формы пункта: приоритет AC1', () => {
    const doc = checklistDocument({ manualTitle: '  Покупки  ' });
    doc.transact(() => {
      const item = new Y.Map<unknown>();
      item.set('id', ITEM_A);
      item.set('text', 'строка вместо Y.Text');
      doc.getArray<unknown>(CHECKLIST_ROOT).push([item]);
    });

    expect(resolveNoteTitle(doc)).toBe('Покупки');
  });

  it('`meta` без `noteType` читается как раньше: заголовок из `title`', () => {
    const doc = new Y.Doc();

    doc.getMap(META_ROOT).set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
    doc.getText(TITLE_ROOT).insert(0, 'Заголовок');

    expect(resolveNoteTitle(doc)).toBe('Заголовок');
  });
});
