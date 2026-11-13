/**
 * Единственный писатель `notes.title` (AC6, AD-26).
 *
 * Проверяется поведение, а не реализация:
 * - дебаунс 300 мс: два применения в окне дают **одну** запись;
 * - нормализация: `trim`, пустая строка → `NULL`;
 * - идемпотентность: повторное применение того же контента не меняет строку
 *   (`IS NOT` в SQL, проверяется через `total_changes()`);
 * - отдельная эксклюзивная транзакция на запись;
 * - восстановление после падения в окне дебаунса: снапшот есть, `title` пуст →
 *   следующая загрузка документа возвращает заголовок;
 * - `dispose` отменяет отложенную запись.
 *
 * Время подменяется фейковыми таймерами, база — настоящая (`openTestDatabase`):
 * SQL-гарантия идемпотентности живёт в SQLite, и на заглушке её не проверить.
 */

import * as Y from 'yjs';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Db, SqlDriver } from '@/shared/lib/storage';
import { insertMany } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { writeSnapshot } from '../../snapshot/snapshotRepository';
import { decodeBase64 } from '../../codec/base64';
import { TITLE_DEBOUNCE_MS } from '@/shared/config';
import { EMPTY_DOCUMENTS } from '@/shared/api/__tests__/contractFixtures';
import { createTitleWriter, subscribeTitleWrites, writeNoteTitle, type TitleWriter } from '../titleWriter';

let db: Db | undefined;
let writer: TitleWriter | undefined;

afterEach(async () => {
  vi.useRealTimers();
  writer?.dispose();
  writer = undefined;
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Строка проекции, к которой пишется заголовок. */
async function seedNote(database: Db, id = 'note-1'): Promise<void> {
  await insertMany(database.driver, [
    {
      id,
      workspaceId: 'ws-test',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 3,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
    },
  ]);
}

async function readTitle(database: Db, id = 'note-1'): Promise<string | null> {
  const rows = await database.driver.getAll<{ title: string | null }>(
    'SELECT title FROM notes WHERE id = ?',
    [id],
  );

  return rows[0]?.title ?? null;
}

/** Документ, из которого писатель читает заголовок. */
function documentWithTitle(title: string): Y.Doc {
  const doc = new Y.Doc();

  if (title.length > 0) {
    doc.getText('title').insert(0, title);
  }

  return doc;
}

function openFrom(database: Db): () => Promise<Pick<Db, 'driver'>> {
  return async () => ({ driver: database.driver });
}

describe('titleWriter: debounce (AC6, AD-26)', () => {
  it('writes the title 300 ms after the last application, not before', async () => {
    const database = await openDatabase();
    await seedNote(database);
    writer = createTitleWriter({ openDatabase: openFrom(database) });

    vi.useFakeTimers();
    writer.schedule('note-1', documentWithTitle('Заголовок'));

    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS - 1);
    // Окно ещё не закрылось: записи нет. `flush` здесь не зовём — он форсирует
    // запись, и проверялся бы уже не дебаунс, а `flush`.
    expect(await readTitle(database)).toBeNull();

    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
    await writer.flush();

    expect(await readTitle(database)).toBe('Заголовок');
  });

  it('collapses two applications inside the window into one write', async () => {
    const database = await openDatabase();
    await seedNote(database);
    const writeTitle = vi.fn(async () => undefined);
    writer = createTitleWriter({
      openDatabase: openFrom(database),
      writeTitle,
    });

    vi.useFakeTimers();
    writer.schedule('note-1', documentWithTitle('Первый'));
    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS - 100);
    writer.schedule('note-1', documentWithTitle('Второй'));
    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
    await writer.flush();

    expect(writeTitle).toHaveBeenCalledTimes(1);
    expect(writeTitle).toHaveBeenCalledWith('note-1', 'Второй');
  });

  it('does not write anything after dispose', async () => {
    const database = await openDatabase();
    await seedNote(database);
    const writeTitle = vi.fn(async () => undefined);
    writer = createTitleWriter({ openDatabase: openFrom(database), writeTitle });

    vi.useFakeTimers();
    writer.schedule('note-1', documentWithTitle('Отменённый'));
    writer.dispose();
    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS * 2);
    await writer.flush();

    expect(writeTitle).not.toHaveBeenCalled();
  });
});

describe('titleWriter: batch of different notes (E2-S5, AC5)', () => {
  it('writes one title per note applied inside the same debounce window', async () => {
    const database = await openDatabase();
    await seedNote(database, 'note-1');
    await seedNote(database, 'note-2');
    await seedNote(database, 'note-3');
    const writeTitle = vi.fn(async () => undefined);
    writer = createTitleWriter({ openDatabase: openFrom(database), writeTitle });

    vi.useFakeTimers();
    // Префетч окна применяет несколько заметок подряд: у каждой должен быть свой
    // заголовок, а не только у последней (иначе список остаётся в плейсхолдерах).
    writer.schedule('note-1', documentWithTitle('Первый'));
    writer.schedule('note-2', documentWithTitle('Второй'));
    writer.schedule('note-3', documentWithTitle('Третий'));
    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
    await writer.flush();

    expect(writeTitle).toHaveBeenCalledTimes(3);
    expect(writeTitle).toHaveBeenCalledWith('note-1', 'Первый');
    expect(writeTitle).toHaveBeenCalledWith('note-2', 'Второй');
    expect(writeTitle).toHaveBeenCalledWith('note-3', 'Третий');
  });

  it('writes all three titles into the database, not just the last one', async () => {
    const database = await openDatabase();
    await seedNote(database, 'note-1');
    await seedNote(database, 'note-2');
    await seedNote(database, 'note-3');
    writer = createTitleWriter({ openDatabase: openFrom(database) });

    writer.schedule('note-1', documentWithTitle('Первый'));
    writer.schedule('note-2', documentWithTitle('Второй'));
    writer.schedule('note-3', documentWithTitle('Третий'));
    await writer.flush();

    expect(await readTitle(database, 'note-1')).toBe('Первый');
    expect(await readTitle(database, 'note-2')).toBe('Второй');
    expect(await readTitle(database, 'note-3')).toBe('Третий');
  });

  it('notifies subscribers after the row is written, once per note', async () => {
    const database = await openDatabase();
    await seedNote(database, 'note-1');
    await seedNote(database, 'note-2');
    writer = createTitleWriter({ openDatabase: openFrom(database) });

    const seen: string[] = [];
    const unsubscribe = subscribeTitleWrites((noteId, title) => {
      seen.push(`${noteId}:${title ?? 'null'}`);
    });

    writer.schedule('note-1', documentWithTitle('Первый'));
    writer.schedule('note-2', documentWithTitle('Второй'));
    await writer.flush();
    unsubscribe();

    expect(seen).toEqual(['note-1:Первый', 'note-2:Второй']);
  });

  it('does not notify when the write failed', async () => {
    const database = await openDatabase();
    await seedNote(database, 'note-1');
    writer = createTitleWriter({
      openDatabase: openFrom(database),
      writeTitle: async () => {
        throw new Error('disk is full');
      },
    });

    const seen: string[] = [];
    const unsubscribe = subscribeTitleWrites((noteId) => seen.push(noteId));

    writer.schedule('note-1', documentWithTitle('Первый'));
    await writer.flush();
    unsubscribe();

    expect(seen).toEqual([]);
  });
});

describe('titleWriter: normalization and idempotence (AC6, AD-26)', () => {
  it('trims the title and stores an empty title as NULL', async () => {
    const database = await openDatabase();
    await seedNote(database);
    writer = createTitleWriter({ openDatabase: openFrom(database) });

    writer.schedule('note-1', documentWithTitle('  Пробелы вокруг  '));
    await writer.flush();
    expect(await readTitle(database)).toBe('Пробелы вокруг');

    writer.schedule('note-1', documentWithTitle('   '));
    await writer.flush();
    expect(await readTitle(database)).toBeNull();
  });

  it('does not change the row when the same title is written twice', async () => {
    const database = await openDatabase();
    await seedNote(database);

    await writeNoteTitle(database.driver, 'note-1', 'Стабильный');
    const before = await database.driver.getAll<{ changes: number }>(
      'SELECT total_changes() AS changes',
    );

    await writeNoteTitle(database.driver, 'note-1', 'Стабильный');
    const after = await database.driver.getAll<{ changes: number }>(
      'SELECT total_changes() AS changes',
    );

    expect(await readTitle(database)).toBe('Стабильный');
    expect(after[0]?.changes).toBe(before[0]?.changes);
  });

  it('writes the title in its own exclusive transaction (AD-25)', async () => {
    const database = await openDatabase();
    await seedNote(database);
    let transactions = 0;
    const wrapped: SqlDriver = {
      exec: (sql) => database.driver.exec(sql),
      run: (sql, params) => database.driver.run(sql, params),
      getAll: (sql, params) => database.driver.getAll(sql, params),
      withExclusiveTransaction: (task) => {
        transactions += 1;

        return database.driver.withExclusiveTransaction(task);
      },
    };

    writer = createTitleWriter({ openDatabase: async () => ({ driver: wrapped }) });
    writer.schedule('note-1', documentWithTitle('Транзакция'));
    await writer.flush();

    expect(transactions).toBe(1);
    expect(await readTitle(database)).toBe('Транзакция');
  });
});

describe('titleWriter: recovery after a crash in the debounce window (AC6)', () => {
  it('restores the title on the next document load when the snapshot exists but title is NULL', async () => {
    const database = await openDatabase();
    await seedNote(database);

    const update = decodeBase64(EMPTY_DOCUMENTS[0]?.updateBase64 ?? '');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, update);
    doc.getText('title').insert(0, 'После падения');
    doc.getXmlFragment('body');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: Y.encodeStateAsUpdate(doc),
      etag: '"ncb1.recover"',
      lastUsedAt: 1,
    });

    // Падение в окне дебаунса: снапшот записан, а `title` остался пустым.
    expect(await readTitle(database)).toBeNull();

    writer = createTitleWriter({ openDatabase: openFrom(database) });
    writer.schedule('note-1', doc);
    await writer.flush();

    expect(await readTitle(database)).toBe('После падения');
  });
});

/* ------------------------------------------------------------------ */
/* E4-S3: у колонки один писатель — контентный слой                    */
/* ------------------------------------------------------------------ */

// Корень проекта: файл лежит в `src/shared/lib/content/title/__tests__`, то есть
// на пять каталогов ниже `src`, поэтому подъёмов шесть.
const PROJECT_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

function walk(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;

    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else files.push(fullPath);
  }

  return files;
}

/** Файлы `src` без тестов: писатель — это продуктовый код, а не ожидания. */
function sourceFiles(): string[] {
  return walk(join(PROJECT_ROOT, 'src'))
    .filter((file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)))
    .filter((file) => !file.includes('__tests__'));
}

function readSource(file: string): string {
  return readFileSync(file, 'utf8');
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

describe('titleWriter: единственный писатель колонки (E4-S3, AC4; AD-26)', () => {
  it('меняет notes.title только контентный слой: `SET title` есть в одном файле', () => {
    // Ищем именно запись колонки: `SET title` в `UPDATE`. Ни экран, ни мост, ни
    // sync не могут записать производную колонку, не написав этот SQL.
    const writers = sourceFiles().filter((file) => /\bSET\s+title\b/i.test(readSource(file)));

    expect(writers.map(projectPath)).toEqual([
      'src/shared/lib/content/title/titleWriter.ts',
    ]);
  });

  it('проекция из сервера не перезаписывает title при upsert', () => {
    const sql = readSource(
      join(PROJECT_ROOT, 'src', 'shared', 'lib', 'storage', 'repositories', 'notesRepository.ts'),
    );
    const conflict = /ON CONFLICT\(id\) DO UPDATE SET([\s\S]*?)`/.exec(sql)?.[1] ?? '';

    // Блок обязан существовать: иначе тест прошёл бы на пустом совпадении.
    expect(conflict.length).toBeGreaterThan(0);
    expect(conflict).not.toMatch(/\btitle\b/);
  });

  it('вставляет строки проекции только репозиторий: второго писателя колонки нет', () => {
    const inserters = sourceFiles().filter((file) => /INSERT\s+INTO\s+notes/i.test(readSource(file)));

    expect(inserters.map(projectPath)).toEqual([
      'src/shared/lib/storage/repositories/notesRepository.ts',
    ]);
  });
});


