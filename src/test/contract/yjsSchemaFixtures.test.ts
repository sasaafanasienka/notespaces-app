/**
 * Conformance `yjsSchema`: исполнение фикстур на чтении `items` (E7-S4, AC7;
 * AD-20, AD-42, AD-44).
 *
 * До этой стори `yjsSchema` исполнялась только на `TEXT`: checklist-документ
 * транскрибировался, но читателя пунктов не существовало, и трасса дубликата ULID
 * оставалась открытым вопросом (E3-S7, «Вне объёма»). Теперь читатель есть, и
 * фикстура доказывает три вещи на пиновых байтах:
 * 1. пустой `CHECKLIST`-документ применяется, проходит guard схемы и даёт пустой
 *    список пунктов; чтение не материализует корень `items`;
 * 2. порядок чтения — порядок документа, а `id`/`text` берутся из элементов;
 * 3. документ с двумя живыми пунктами с одним ULID отвергается типизированно и не
 *    меняется ни на байт (трасса `duplicate checklist item id`).
 *
 * Байты документов — те же hex-векторы, что в `fixtures.ts` (транскрипция
 * `contracts/fixtures.yaml`), поэтому тест исполняет контракт, а не свою копию.
 */

import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  CHECKLIST_ERROR_CODES,
  ChecklistReadError,
  commitChecklistMutation,
  insertItem,
  readChecklistItems,
  setTitleWriter,
  type TitleWriter,
} from '@/shared/lib/content';
import {
  materializeDocumentRoots,
  readDocumentShape,
} from '@/shared/lib/content/document';
import type { Db } from '@/shared/lib/storage';
import { insertMany } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';
import {
  bytesToHex,
  DUPLICATE_CHECKLIST_ITEM_TRACE,
  hexToBytes,
  YJS_SCHEMA_DOCUMENTS,
  type ContractYjsSchemaDocument,
} from '@/test/contract/fixtures';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YQ';

/** Документ из байтов фикстуры: применяется ровно `update`, без правок. */
function documentFromFixture(fixture: ContractYjsSchemaDocument): Y.Doc {
  const doc = new Y.Doc();

  Y.applyUpdate(doc, hexToBytes(fixture.updateHex));

  return doc;
}

/** Фикстура пустого `CHECKLIST`-документа: единственная с корнем `items`. */
function checklistFixture(): ContractYjsSchemaDocument {
  const fixture = YJS_SCHEMA_DOCUMENTS.find((candidate) => candidate.noteType === 'CHECKLIST');

  if (fixture === undefined) {
    throw new Error('yjsSchema has no CHECKLIST document');
  }

  return fixture;
}

/**
 * Вставляет пункт в `items`: `id`, `text` и, если задан, `checked`.
 *
 * `text` пишется `Y.Text` (E9-S1, AC6): контракт `documentSchema.checklist.item`
 * говорит буквально `text: Y.Text`, а до этой стори фикстура писала строку,
 * потому что писателя пунктов не было, а читатель молча отдавал `''`. Строковый
 * `text` после E9-S1 — документ вне схемы, и закреплять его фикстурой нельзя.
 */
function addItem(
  doc: Y.Doc,
  fields: { readonly id: string; readonly text: string; readonly checked?: boolean },
): void {
  const item = new Y.Map<unknown>();
  const text = new Y.Text();

  text.insert(0, fields.text);

  item.set('id', fields.id);
  item.set('text', text);

  if (fields.checked !== undefined) {
    item.set('checked', fields.checked);
  }

  doc.getArray<unknown>('items').push([item]);
}

/** Вставляет элемент «как есть»: только для проверки отказов формы (AC6). */
function addRawItem(doc: Y.Doc, fields: Readonly<Record<string, unknown>>): void {
  const item = new Y.Map<unknown>();

  for (const [key, value] of Object.entries(fields)) {
    item.set(key, value);
  }

  doc.getArray<unknown>('items').push([item]);
}

/** Код отказа чтения: тест обязан видеть причину, а не текст сообщения. */
function readErrorCode(doc: Y.Doc): string {
  try {
    readChecklistItems(doc);
  } catch (error) {
    if (error instanceof ChecklistReadError) {
      return error.code;
    }

    throw error;
  }

  throw new Error('Expected a checklist read refusal');
}

/** Байты документа: доказательство, что чтение не изменило его. */
function documentBytes(doc: Y.Doc): string {
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

describe('yjsSchema: пустой CHECKLIST-документ (AC7)', () => {
  it('applies the fixture, passes the schema guard and reads no items', () => {
    const fixture = checklistFixture();
    const doc = documentFromFixture(fixture);

    try {
      // Фикстура кодирует только `meta`: пустые корни не попадают в state.
      expect([...doc.share.keys()]).toEqual(['meta']);

      const shape = readDocumentShape(doc);

      expect(shape?.noteType).toBe('CHECKLIST');
      expect(shape?.schemaVersion).toBe(fixture.schemaVersion);

      // До материализации корня нет: читатель возвращает пустой список и не
      // создаёт его (AD-43: чтение не пишет в документ).
      expect(readChecklistItems(doc)).toEqual([]);
      expect(doc.share.has('items')).toBe(false);

      materializeDocumentRoots(doc, 'CHECKLIST');

      expect(doc.getArray('items')).toBeInstanceOf(Y.Array);
      expect(readChecklistItems(doc)).toEqual([]);

      // Применённый документ — те же операции, что у релизного артефакта.
      expect(bytesToHex(Y.encodeStateVector(doc))).toBe(fixture.stateVectorHex);
    } finally {
      doc.destroy();
    }
  });
});

describe('yjsSchema: порядок чтения items (AC5, AC7)', () => {
  it('reads id and text in document order, not in identifier order', () => {
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');

      // Порядок намеренно не совпадает с порядком ULID: C, A, B.
      addItem(doc, { id: ITEM_C, text: 'third' });
      addItem(doc, { id: ITEM_A, text: 'first', checked: true });
      addItem(doc, { id: ITEM_B, text: 'second' });

      expect(readChecklistItems(doc)).toEqual([
        { id: ITEM_C, text: 'third' },
        { id: ITEM_A, text: 'first' },
        { id: ITEM_B, text: 'second' },
      ]);
    } finally {
      doc.destroy();
    }
  });
});

describe('yjsSchema: форма элемента (AC2, AC3, AC6)', () => {
  it('refuses a string text on the fixture document without changing its bytes', () => {
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');
      addRawItem(doc, { id: ITEM_A, text: 'plain string' });

      const before = documentBytes(doc);

      expect(readErrorCode(doc)).toBe(CHECKLIST_ERROR_CODES.unsupportedText);
      // Чтение ничего не «починило»: те же байты (AD-43).
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an unknown field on the fixture document', () => {
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');
      addRawItem(doc, { id: ITEM_A, text: new Y.Text(), extra: true });
      expect(readErrorCode(doc)).toBe(CHECKLIST_ERROR_CODES.unsupportedItem);
    } finally {
      doc.destroy();
    }
  });
});

describe('yjsSchema: трасса duplicate checklist item id (AC5, AC7)', () => {  it('names the file that executes the trace it transcribed', () => {
    // Поле `executedInThisStory` относится к E3-S7 и остаётся `false`; факт
    // исполнения записан отдельно, чтобы история не переписывалась.
    expect(DUPLICATE_CHECKLIST_ITEM_TRACE.executedInThisStory).toBe(false);
    expect(DUPLICATE_CHECKLIST_ITEM_TRACE.executedBy).toBe(
      'src/test/contract/yjsSchemaFixtures.test.ts',
    );
  });

  it('refuses two live items with one ULID and keeps the document untouched', () => {
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');

      const duplicateId = DUPLICATE_CHECKLIST_ITEM_TRACE.duplicateItemId;

      addItem(doc, { id: duplicateId, text: 'first' });
      addItem(doc, { id: duplicateId, text: 'second' });

      const before = documentBytes(doc);

      try {
        readChecklistItems(doc);
        throw new Error('Expected the duplicate item id to be refused');
      } catch (error) {
        expect(error).toBeInstanceOf(ChecklistReadError);
        expect((error as ChecklistReadError).code).toBe(
          CHECKLIST_ERROR_CODES.duplicateItemId,
        );
      }

      // Отказ атомарен: документ не «исправлен» и не переписан (AD-43).
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });
});

/*
 * Исполнение фикстур на пути **записи** (E9-S5, AC5; AD-44).
 *
 * До этой стори `yjsSchema` исполнялась только читателями: можно было доказать,
 * что пустой `CHECKLIST` читается и что дубликат `id` отвергается чтением, но не
 * то, что путь записи (единственная дверь `commitChecklistMutation`) ведёт себя по
 * контракту. Здесь фикстура идёт в дверь: настоящая SQLite, настоящий `Y.Doc`,
 * настоящая схема v1.
 */
describe('yjsSchema: исполнение на пути записи (AC5; AD-44)', () => {
  const NOTE_ID = 'note-e9-s5-conformance';
  const WORKSPACE_ID = 'workspace-e9-s5-conformance';
  const GENERATION = 3;

  let db: Db | undefined;

  /** Заглушка писателя заголовка: дебаунс не оставляет живых таймеров. */
  function inertTitleWriter(): TitleWriter {
    return {
      schedule: () => undefined,
      flush: async () => undefined,
      dispose: () => undefined,
    };
  }

  beforeEach(() => {
    setTitleWriter(inertTitleWriter());
  });

  afterEach(async () => {
    setTitleWriter(null);
    await db?.close();
    db = undefined;
  });

  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();

    // Строка проекции пишется продуктовым репозиторием, а не SQL в тесте:
    // второго писателя `notes` нет (AD-26), и страж это проверяет сканом `src`.
    await insertMany(db.driver, [
      {
        id: NOTE_ID,
        workspaceId: WORKSPACE_ID,
        title: null,
        type: 'CHECKLIST',
        lifecycle: 'READY',
        noteGeneration: GENERATION,
        version: 1,
        rawJson: JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        updatedAt: '2026-11-16T00:00:00.000Z',
      },
    ]);

    return db;
  }

  function options(database: Db) {
    return { openDatabase: async () => ({ driver: database.driver }) };
  }

  async function tailRowCount(database: Db): Promise<number> {
    const rows = await database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_updates',
    );

    return Number(rows[0]?.total ?? 0);
  }

  it('пустой CHECKLIST принимается, первый пункт создаёт items и не ломает meta/title', async () => {
    const database = await openDatabase();
    const doc = documentFromFixture(checklistFixture());

    try {
      // Фикстура кодирует только `meta`: `items` и `title` пока не существуют.
      expect(doc.share.has('items')).toBe(false);
      expect(doc.share.has('title')).toBe(false);

      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_A, text: 'first' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, sent: true, itemCount: 1, itemIds: [ITEM_A] });
      expect(await tailRowCount(database)).toBe(1);

      // Запись создала корень `items` — ровно им, а не чтением (AD-43).
      expect(doc.share.has('items')).toBe(true);
      expect(readChecklistItems(doc)).toEqual([{ id: ITEM_A, text: 'first' }]);
      // `meta` цел, `title` не материализован: правило заголовка — S4.
      expect(readDocumentShape(doc)).toMatchObject({
        schemaVersion: checklistFixture().schemaVersion,
        noteType: 'CHECKLIST',
      });
      expect(doc.share.has('title')).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('дубликат id из фикстуры отвергается на записи целиком и не пишет строки', async () => {
    const database = await openDatabase();
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');

      const duplicateId = DUPLICATE_CHECKLIST_ITEM_TRACE.duplicateItemId;

      addItem(doc, { id: duplicateId, text: 'first' });
      addItem(doc, { id: duplicateId, text: 'second' });

      const before = documentBytes(doc);

      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          // Мутация любая: документ уже вне схемы, и дверь обязана отвергнуть
          // правку целиком, а не «применить то, что получилось».
          mutation: (items) => {
            insertItem(items, { id: ITEM_A, text: 'third' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toEqual({
        ok: false,
        code: CHECKLIST_ERROR_CODES.duplicateItemId,
      });
      // Эквивалент контрактного `DOCUMENT_SCHEMA_INVALID` — код клиента.
      expect(CHECKLIST_ERROR_CODES.duplicateItemId).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
      expect(await tailRowCount(database)).toBe(0);
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });

  it('строковый text и неизвестное поле отвергаются и при попытке записи', async () => {
    const database = await openDatabase();
    const doc = documentFromFixture(checklistFixture());

    try {
      materializeDocumentRoots(doc, 'CHECKLIST');
      addRawItem(doc, { id: ITEM_A, text: 'plain string' });

      const before = documentBytes(doc);

      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_B, text: 'second' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toEqual({ ok: false, code: CHECKLIST_ERROR_CODES.unsupportedText });
      expect(await tailRowCount(database)).toBe(0);
      expect(documentBytes(doc)).toBe(before);

      // Неизвестное поле — тот же исход: документ вне схемы не «починится»
      // первой правкой (AD-43).
      const unknown = documentFromFixture(checklistFixture());

      try {
        materializeDocumentRoots(unknown, 'CHECKLIST');
        addRawItem(unknown, { id: ITEM_A, text: new Y.Text(), extra: true });

        const unknownBefore = documentBytes(unknown);

        const second = await commitChecklistMutation(
          {
            noteId: NOTE_ID,
            generation: GENERATION,
            doc: unknown,
            mutation: (items) => {
              insertItem(items, { id: ITEM_B, text: 'second' });
            },
            send: () => true,
          },
          options(database),
        );

        expect(second).toEqual({ ok: false, code: CHECKLIST_ERROR_CODES.unsupportedItem });
        expect(await tailRowCount(database)).toBe(0);
        expect(documentBytes(unknown)).toBe(unknownBefore);
      } finally {
        unknown.destroy();
      }
    } finally {
      doc.destroy();
    }
  });
});
