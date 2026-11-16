/**
 * Схема на границе: предикат редактируемости и отсутствие второго литерала
 * версии (E4-S4, AC1, AC3, AC4; AD-38, AD-43).
 *
 * Что доказывается:
 * - решение «править можно» складывается из `notes.type` и `meta.schemaVersion`,
 *   прочитанной существующим `readDocumentSchemaVersion` (через
 *   `readDocumentShape`), а не из второго сравнения в экране;
 * - неизвестная версия (`2`) и документ вне схемы v1 (посторонний корень, `body`
 *   у `CHECKLIST`, два корня контента) дают `SCHEMA_UNSUPPORTED`;
 * - `CHECKLIST` даёт `NOTE_TYPE_UNSUPPORTED` без полоски read-only — это штатный
 *   нативный read-only (FR11, UX-DR4);
 * - в `src` нет второго литерала версии схемы: тест-скан, а не обещание.
 *
 * Тесты без сети и без рендера: только `Y.Doc` и чистый предикат (NFR2).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { resolveChecklistEditability, resolveNoteEditability, type NoteEditability } from '../editability';
import { DOCUMENT_SCHEMA_VERSION, readDocumentSchemaVersion, readDocumentShape } from '../schema';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

/** Документ схемы: `meta` обязателен, корень контента — по типу заметки (AD-43). */
function makeDocument(
  noteType = 'TEXT',
  schemaVersion: number = DOCUMENT_SCHEMA_VERSION,
): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', schemaVersion);
  meta.set('noteType', noteType);
  doc.getText('title');

  if (noteType === 'TEXT') doc.getXmlFragment('body');
  else doc.getArray('items');

  return doc;
}

/** Решение по документу так, как его примет контроллер: тип из проекции + версия. */
function editabilityOf(doc: Y.Doc, noteType = 'TEXT'): NoteEditability {
  return resolveNoteEditability({
    noteType,
    schemaVersion: readDocumentSchemaVersion(doc),
  });
}

function productionFiles(): string[] {
  const testRoot = join(PROJECT_ROOT, 'src', 'test');
  const files: string[] = [];

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;

      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };

  walk(join(PROJECT_ROOT, 'src'));

  return files.filter(
    (file) =>
      SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
      !file.includes('__tests__') &&
      !file.startsWith(testRoot),
  );
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

describe('resolveNoteEditability: документ схемы v1 правится (E4-S4, AC4)', () => {
  it('TEXT и известная схема — правка включена, причины нет', () => {
    const doc = makeDocument('TEXT');

    expect(readDocumentSchemaVersion(doc)).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(editabilityOf(doc)).toEqual({ editable: true, reason: null });
  });

  it('версия берётся из DOCUMENT_SCHEMA_VERSION, а не из литерала в предикате', () => {
    // Тот же документ, но версия передана константой: второго «1» в сравнении нет.
    expect(
      resolveNoteEditability({
        noteType: 'TEXT',
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
      }),
    ).toEqual({ editable: true, reason: null });
  });
});

describe('resolveNoteEditability: неизвестная схема — read-only (E4-S4, AC1)', () => {
  it('meta.schemaVersion = 2 даёт SCHEMA_UNSUPPORTED, текст при этом читается', () => {
    const doc = makeDocument('TEXT', 2);
    doc.getXmlFragment('body').push([new Y.XmlElement('paragraph')]);

    expect(readDocumentSchemaVersion(doc)).toBe(2);
    expect(editabilityOf(doc)).toEqual({ editable: false, reason: 'SCHEMA_UNSUPPORTED' });
    // Чтение схеме не подчинено: форма документа разбирается и при чужой версии.
    expect(readDocumentShape(doc)).not.toBeNull();
  });

  it('документ вне схемы v1 (посторонний корень) даёт SCHEMA_UNSUPPORTED', () => {
    const doc = makeDocument('TEXT');
    doc.getMap('extra');

    expect(readDocumentShape(doc)).toBeNull();
    expect(editabilityOf(doc)).toEqual({ editable: false, reason: 'SCHEMA_UNSUPPORTED' });
  });

  it('два корня контента одновременно по-прежнему отвергаются', () => {
    const doc = makeDocument('TEXT');
    doc.getArray('items');

    expect(readDocumentShape(doc)).toBeNull();
    expect(editabilityOf(doc)).toEqual({ editable: false, reason: 'SCHEMA_UNSUPPORTED' });
  });

  it('body у CHECKLIST — документ вне схемы, правки нет', () => {
    const doc = makeDocument('CHECKLIST');
    doc.getXmlFragment('body');

    expect(readDocumentShape(doc)).toBeNull();
    expect(editabilityOf(doc, 'CHECKLIST')).toEqual({
      editable: false,
      reason: 'NOTE_TYPE_UNSUPPORTED',
    });
  });
});

describe('resolveNoteEditability: CHECKLIST — нативный read-only (E4-S4, AC3; FR11)', () => {
  it('чек-лист схемы v1 не редактируется и не просит полоску', () => {
    const doc = makeDocument('CHECKLIST');

    expect(readDocumentSchemaVersion(doc)).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(editabilityOf(doc, 'CHECKLIST')).toEqual({
      editable: false,
      reason: 'NOTE_TYPE_UNSUPPORTED',
    });
  });

  it('неизвестный тип заметки — тоже отказ, а не «попробуем» (AD-38)', () => {
    expect(
      resolveNoteEditability({
        noteType: 'UNKNOWN',
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
      }),
    ).toEqual({ editable: false, reason: 'NOTE_TYPE_UNSUPPORTED' });
  });
});

describe('версия схемы не продублирована литералом (E4-S4, AC4)', () => {
  it('в src нет сравнения schemaVersion с числом', () => {
    // Литерал версии в сравнении разошёлся бы с `DOCUMENT_SCHEMA_VERSION` молча:
    // документ новой версии считался бы редактируемым (или наоборот).
    const offenders = productionFiles()
      .filter((file) => /\bschemaVersion\b\s*(?:===|!==|==|!=|=|:)\s*\d/.test(readFileSync(file, 'utf8')))
      .map(projectPath);

    expect(offenders).toEqual([]);
  });

  it('константа версии объявлена ровно в одном файле', () => {
    const definitions = productionFiles()
      .filter((file) => /DOCUMENT_SCHEMA_VERSION\s*=\s*\d/.test(readFileSync(file, 'utf8')))
      .map(projectPath);

    expect(definitions).toEqual(['src/shared/lib/content/document/schema.ts']);
  });

  it('предикат читает версию из константы, а не из числа', () => {
    const source = readFileSync(
      join(PROJECT_ROOT, 'src', 'shared', 'lib', 'content', 'document', 'editability.ts'),
      'utf8',
    );

    expect(source).toContain('DOCUMENT_SCHEMA_VERSION');
    expect(source).not.toMatch(/schemaVersion\s*[!=]==?\s*\d/);
  });
});

/**
 * Второй предикат — для пунктов чек-листа (E9-S2, AC1, AC5; AD-43, AD-50).
 *
 * Тот же вход и тот же словарь причин, но другой ответ: `CHECKLIST` правится,
 * `TEXT` — нет. Старый предикат при этом **не** ослаблен: `TEXT`-редактор на
 * чек-листе по-прежнему не включается (WebView в чек-лист не вовлекается, AD-27).
 */
describe('resolveChecklistEditability: чек-лист правится своим предикатом (E9-S2)', () => {
  it('CHECKLIST и известная схема — правка пунктов включена', () => {
    expect(
      resolveChecklistEditability({
        noteType: 'CHECKLIST',
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
      }),
    ).toEqual({ editable: true, reason: null });
  });

  it('неизвестная схема — SCHEMA_UNSUPPORTED, та же причина, что у TEXT', () => {
    expect(
      resolveChecklistEditability({ noteType: 'CHECKLIST', schemaVersion: 2 }),
    ).toEqual({ editable: false, reason: 'SCHEMA_UNSUPPORTED' });
    // Документ вне схемы (`null`) — тоже отказ, а не «попробуем» (AD-38).
    expect(resolveChecklistEditability({ noteType: 'CHECKLIST', schemaVersion: null })).toEqual({
      editable: false,
      reason: 'SCHEMA_UNSUPPORTED',
    });
  });

  it('не чек-лист и неизвестный тип — NOTE_TYPE_UNSUPPORTED', () => {
    for (const noteType of ['TEXT', 'UNKNOWN']) {
      expect(
        resolveChecklistEditability({ noteType, schemaVersion: DOCUMENT_SCHEMA_VERSION }),
      ).toEqual({ editable: false, reason: 'NOTE_TYPE_UNSUPPORTED' });
    }
  });

  it('старый предикат не ослаблен: чек-лист и для него — нативный read-only', () => {
    for (const schemaVersion of [DOCUMENT_SCHEMA_VERSION, 2, null]) {
      expect(resolveNoteEditability({ noteType: 'CHECKLIST', schemaVersion })).toEqual({
        editable: false,
        reason: 'NOTE_TYPE_UNSUPPORTED',
      });
    }
  });
});
