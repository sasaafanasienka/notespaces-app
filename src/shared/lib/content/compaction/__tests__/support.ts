/**
 * Общая обвязка тестов компакции (E3-S5).
 *
 * Зачем отдельный модуль, а не копия в каждом файле. Шесть тестовых файлов
 * проверяют разные правила одной операции, и им нужны одни и те же вещи:
 * документ с `meta`/`title`/`body`, DV трёх видов (полный, неполный, пустой),
 * строка проекции `notes`, чтение `yjs_snapshot`/`yjs_updates` и драйверы-обёртки
 * (трасса SQL, инъектированная ошибка, вставка апдейта в момент DV). Копия этих
 * пятнадцати строк в каждом файле разошлась бы в ожиданиях — то есть тесты
 * начали бы проверять разные вещи под одинаковыми именами.
 *
 * Настоящий SQLite, а не заглушка: проверяется порядок записей, откат и
 * пересчёт объёма, а это свойства транзакции, которых у заглушки нет.
 */

import * as Y from 'yjs';

import { insertMany, type Db, type SqlDriver, type SqlValue } from '@/shared/lib/storage';

import type { ContentBudgetOptions } from '../../budget/eviction';
import { writeSnapshot } from '../../snapshot/snapshotRepository';
import { appendUpdate } from '../../tail/tailRepository';
import {
  compactWithDurableStateVector,
  type CompactionResult,
} from '../compaction';

/** Заметка сценария и её generation. */
export const NOTE_ID = 'note-1';
export const GENERATION = 3;

/** «Сейчас» сценария: фиксированные часы, чтобы `last_used_at` был предсказуем. */
export const NOW = 1_760_000_000_000;

/** Строка проекции заметки: без неё generation не с чем сравнивать (AD-35). */
export async function seedNote(
  database: Db,
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<void> {
  await insertMany(database.driver, [
    {
      id: options.noteId ?? NOTE_ID,
      workspaceId: 'ws-measure',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: options.generation ?? GENERATION,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
      title: null,
    },
  ]);
}

/** Документ сценария: снимок-основа и N инкрементальных апдейтов поверх него. */
export interface DocumentFixture {
  /** `state` снапшота до компакции. */
  readonly base: Uint8Array;
  /** Апдейты поверх основы, каждый — отдельная строка tail'а. */
  readonly increments: readonly Uint8Array[];
  /** State vector, покрывающий всё: `base` + все инкременты. */
  readonly stateVector: Uint8Array;
  /** Полный state всего документа — для сравнения «до/после» побайтово. */
  readonly fullState: Uint8Array;
  /** Заголовок, который должен оказаться в `notes.title` и в документе. */
  readonly title: string;
}

/**
 * Собирает документ схемы v1 и разрезает его на основу + инкременты.
 *
 * `meta` кладётся в основу (карта не меняется дальше), `title` наращивается
 * кусками, `body` получает по параграфу с текстом на каждый кусок. Так каждый
 * инкремент несёт и текст, и оформление — то есть эквивалентность проверяется на
 * `title`, `body` и `meta` одновременно (AC7).
 */
export function buildDocument(chunks: readonly string[]): DocumentFixture {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');

  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');

  const body = doc.getXmlFragment('body');
  const title = doc.getText('title');

  const base = Y.encodeStateAsUpdate(doc);
  let vector = Y.encodeStateVector(doc);

  const increments: Uint8Array[] = [];

  for (const chunk of chunks) {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(chunk)]);
    body.insert(body.length, [paragraph]);
    title.insert(title.length, chunk);

    increments.push(Y.encodeStateAsUpdate(doc, vector));
    vector = Y.encodeStateVector(doc);
  }

  const stateVector = Y.encodeStateVector(doc);
  const fullState = Y.encodeStateAsUpdate(doc);
  const titleText = title.toString();

  doc.destroy();

  return { base, increments, stateVector, fullState, title: titleText };
}

/**
 * Инкремент того же документа: ещё один параграф и ещё кусок заголовка.
 *
 * Нужен сценариям «апдейт пришёл после DV»: это правка той же заметки, а не
 * слияние двух независимых документов (у второго документа своя `meta`, и её
 * применение к первому — это конфликт карт с удалением проигравшего, то есть
 * другой сценарий, чем «правка пришла позже»).
 */
export function buildIncrementAfter(fixture: DocumentFixture, chunk: string): Uint8Array {
  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, fixture.base);
    for (const increment of fixture.increments) {
      Y.applyUpdate(doc, increment);
    }

    const vector = Y.encodeStateVector(doc);
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(chunk)]);

    const body = doc.getXmlFragment('body');
    body.insert(body.length, [paragraph]);

    const title = doc.getText('title');
    title.insert(title.length, chunk);

    return Y.encodeStateAsUpdate(doc, vector);
  } finally {
    doc.destroy();
  }
}

/** DV, покрывающий только первые `count` инкрементов (для «дырявого» DV). */export function partialStateVector(
  base: Uint8Array,
  increments: readonly Uint8Array[],
  count: number,
): Uint8Array {
  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, base);

    for (const increment of increments.slice(0, count)) {
      Y.applyUpdate(doc, increment);
    }

    return Y.encodeStateVector(doc);
  } finally {
    doc.destroy();
  }
}

/** Пустой state vector сервера, который ничего не закоммитил: `[0]` (FR2). */
export function emptyStateVector(): Uint8Array {
  return new Uint8Array([0]);
}

/**
 * DV по основе и апдейтам: ровно то, что сервер пришлёт после их приёма (E5-S1).
 *
 * Отдельная функция, а не «взять `stateVector` фикстуры»: сценарии с удалениями
 * добавляют строки по одной, и DV обязан покрывать ровно те структуры, что уже
 * лежат в tail'е, иначе тест проверял бы отказ вместо компакции.
 */
export function stateVectorAfter(
  base: Uint8Array,
  updates: readonly Uint8Array[],
): Uint8Array {
  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, base);
    for (const update of updates) {
      Y.applyUpdate(doc, update);
    }

    return Y.encodeStateVector(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Документ с удалениями, разрезанный на строки того вида, что даёт редактор
 * (E5-S1, AC2, AC3, AC7).
 *
 * `base` — снапшот-основа. `mixed` — одна обычная правка: вставка и удаление
 * одной транзакцией, то есть структуры **и** delete set. `deletion`/`deletion2` —
 * чистые удаления (0 структур): так выглядит нажатие «удалить», когда структур не
 * добавляется. `structural1/2` — последующие вставки: после первого удаления
 * **любой** апдейт Yjs несёт накопленный delete set целиком, поэтому они тоже
 * приносят delete set, но уже вместе со структурами.
 */
export interface DeleteSetFixture {
  readonly base: Uint8Array;
  readonly mixed: Uint8Array;
  readonly deletion: Uint8Array;
  readonly deletion2: Uint8Array;
  readonly structural1: Uint8Array;
  readonly structural2: Uint8Array;
  /** DV, покрывающий структуры `base` + `mixed`. */
  readonly afterMixed: Uint8Array;
  /** DV, покрывающий структуры всего документа. */
  readonly full: Uint8Array;
}

/** Собирает сценарий с удалениями на настоящем Yjs (clientID не 1, AD-43). */
export function buildDeleteSetFixture(): DeleteSetFixture {
  const origin = new Y.Doc();

  origin.getText('title').insert(0, 'abcdefghij');
  // Контрольный блок в `body`: эквивалентность проверяется и на нём (AC7).
  const block = new Y.XmlElement('paragraph');
  block.insert(0, [new Y.XmlText('Первый абзац')]);
  origin.getXmlFragment('body').insert(0, [block]);

  const base = Y.encodeStateAsUpdate(origin);
  origin.destroy();

  const client = new Y.Doc();

  Y.applyUpdate(client, base);

  const title = client.getText('title');
  const start = Y.encodeStateVector(client);

  // Обычная правка: вставка и удаление одной транзакцией.
  client.transact(() => {
    title.insert(title.length, 'klm');
    title.delete(0, 3);
  });

  const mixed = Y.encodeStateAsUpdate(client, start);
  const afterMixed = Y.encodeStateVector(client);

  // Чистые удаления: структур не добавляется, поэтому апдейт — только delete set.
  title.delete(0, 2);
  const deletion = Y.encodeStateAsUpdate(client, afterMixed);

  const afterDeletion = Y.encodeStateVector(client);

  title.delete(0, 1);
  const deletion2 = Y.encodeStateAsUpdate(client, afterDeletion);

  const afterDeletion2 = Y.encodeStateVector(client);

  title.insert(title.length, 'X');
  const structural1 = Y.encodeStateAsUpdate(client, afterDeletion2);

  const afterStructural1 = Y.encodeStateVector(client);

  title.insert(title.length, 'Y');
  const structural2 = Y.encodeStateAsUpdate(client, afterStructural1);

  const full = Y.encodeStateVector(client);

  client.destroy();

  return { base, mixed, deletion, deletion2, structural1, structural2, afterMixed, full };
}

/** Байты строки tail'а по `seq` — проверка содержимого DS-строки. */
export async function readUpdateAt(
  database: Db,
  seq: number,
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<Uint8Array> {
  const rows = await database.driver.getAll<{ update: unknown }>(
    'SELECT "update" FROM yjs_updates WHERE note_id = ? AND generation = ? AND seq = ?',
    [options.noteId ?? NOTE_ID, options.generation ?? GENERATION, seq],
  );
  const value = rows[0]?.update;

  if (!(value instanceof Uint8Array)) {
    throw new Error('yjs_updates.update is not a BLOB');
  }

  return value;
}

/** Delete set апдейта в виде, пригодном для `Y.equalDeleteSets` (сравнение на байтах). */
export function deleteSetOf(update: Uint8Array): ReturnType<typeof Y.decodeUpdate>['ds'] {
  return Y.decodeUpdate(update).ds;
}

/** Кладёт снапшот с явными `applied_seq` и `etag` — стартовое состояние сценария. */
export async function seedSnapshot(
  database: Db,
  options: {
    readonly noteId?: string;
    readonly generation?: number;
    readonly state: Uint8Array;
    readonly appliedSeq?: number;
    readonly etag?: string | null;
    readonly lastUsedAt?: number;
  },
): Promise<void> {
  await writeSnapshot(database.driver, {
    noteId: options.noteId ?? NOTE_ID,
    generation: options.generation ?? GENERATION,
    state: options.state,
    appliedSeq: options.appliedSeq ?? 0,
    etag: options.etag === undefined ? '"ncb1.seed"' : options.etag,
    lastUsedAt: options.lastUsedAt ?? NOW - 1000,
  });
}

/** Пишет инкременты в tail по порядку: `seq` = 1..N (монотонный `appendUpdate`). */
export async function appendIncrements(
  database: Db,
  increments: readonly Uint8Array[],
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<readonly number[]> {
  const seqs: number[] = [];

  for (const update of increments) {
    seqs.push(
      await appendUpdate(database.driver, {
        noteId: options.noteId ?? NOTE_ID,
        generation: options.generation ?? GENERATION,
        update,
      }),
    );
  }

  return seqs;
}

/** Строка tail'а в форме, нужной проверкам (без байтов). */
export interface TailRow {
  readonly seq: number;
  readonly acked: number;
  readonly quarantined: number;
  readonly bytes: number;
}

/** Все строки tail'а пары по возрастанию `seq` — включая подтверждённые. */
export async function readTailRows(
  database: Db,
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<readonly TailRow[]> {
  return database.driver.getAll<TailRow>(
    `SELECT seq, acked, quarantined, length("update") AS bytes
     FROM yjs_updates WHERE note_id = ? AND generation = ? ORDER BY seq ASC`,
    [options.noteId ?? NOTE_ID, options.generation ?? GENERATION],
  );
}

/** Строка снапшота в форме, нужной проверкам. */
export interface SnapshotRow {
  readonly state: Uint8Array;
  readonly appliedSeq: number;
  readonly etag: string | null;
  readonly lastUsedAt: number;
  readonly bytes: number;
}

/** Снапшот пары; `null` — строки нет. */
export async function readSnapshotRow(
  database: Db,
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<SnapshotRow | null> {
  const rows = await database.driver.getAll<{
    state: unknown;
    applied_seq: number;
    etag: string | null;
    last_used_at: number;
    bytes: number;
  }>(
    `SELECT state, applied_seq, etag, last_used_at, length(state) AS bytes
     FROM yjs_snapshot WHERE note_id = ? AND generation = ?`,
    [options.noteId ?? NOTE_ID, options.generation ?? GENERATION],
  );
  const row = rows[0];

  if (row === undefined) {
    return null;
  }

  const state = row.state;

  return {
    state:
      state instanceof Uint8Array
        ? state
        : new Uint8Array(state instanceof ArrayBuffer ? state : new ArrayBuffer(0)),
    appliedSeq: row.applied_seq,
    etag: row.etag,
    lastUsedAt: row.last_used_at,
    bytes: row.bytes,
  };
}

/** Байты `yjs_updates` пары: то же число, что печатают замеры (AC9). */
export async function tailBytesOf(
  database: Db,
  options: { readonly noteId?: string; readonly generation?: number } = {},
): Promise<number> {
  const rows = await database.driver.getAll<{ bytes: number | null }>(
    'SELECT COALESCE(SUM(length("update")), 0) AS bytes FROM yjs_updates WHERE note_id = ? AND generation = ?',
    [options.noteId ?? NOTE_ID, options.generation ?? GENERATION],
  );

  return Number(rows[0]?.bytes ?? 0);
}

/** Строка `notes` пары: после компакции проверяется `title` (AD-26). */
export async function readNoteTitle(database: Db, noteId = NOTE_ID): Promise<string | null> {
  const rows = await database.driver.getAll<{ title: string | null }>(
    'SELECT title FROM notes WHERE id = ?',
    [noteId],
  );

  return rows[0]?.title ?? null;
}

/** Открытие базы для функций контентного слоя — тесту нужна только подмена. */
export function openFrom(database: Db) {
  return async () => ({ driver: database.driver });
}

/** Сценарий компакции: заметка, снапшот-основа, N инкрементов в tail (seq 1..N). */
export async function seedCompactionScenario(
  database: Db,
  chunks: readonly string[] = ['За', 'мет', 'ка'],
): Promise<DocumentFixture> {
  const fixture = buildDocument(chunks);

  await seedNote(database);
  await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.seed"' });
  await appendIncrements(database, fixture.increments);

  return fixture;
}

/** Вход вызова компакции с фиксированными часами и подменённым драйвером. */
export interface RunCompactionOptions {
  readonly noteId?: string;
  readonly generation?: number;
  readonly now?: number;
  /** Драйвер-обёртка (трасса, инъектированная ошибка, вставка после DV). */
  readonly driver?: SqlDriver;
  /** Настройки бюджетного шага: предел и guard'ы E2-S6 (AC8). */
  readonly budget?: ContentBudgetOptions;
}

/** Один вызов `compactWithDurableStateVector` с обвязкой теста. */
export async function runCompaction(
  database: Db,
  durableStateVector: Uint8Array,
  options: RunCompactionOptions = {},
): Promise<CompactionResult> {
  const budget = options.budget;

  return compactWithDurableStateVector(
    {
      noteId: options.noteId ?? NOTE_ID,
      generation: options.generation ?? GENERATION,
      durableStateVector,
      now: options.now ?? NOW,
    },
    {
      openDatabase: async () => ({ driver: options.driver ?? database.driver }),
      ...(budget === undefined ? {} : { budget }),
    },
  );
}

/** Метка SQL-инструкции для трассы порядка шагов (AC4). */
function traceTag(sql: string): string | null {
  if (/UPDATE yjs_updates\s+SET acked = 1/.test(sql)) {
    return 'ack';
  }

  if (sql.includes('INSERT INTO yjs_snapshot') && sql.includes('SET state = excluded.state')) {
    return 'snapshot:state';
  }

  if (/UPDATE yjs_snapshot/.test(sql) && /SET applied_seq/.test(sql)) {
    return 'snapshot:applied';
  }

  // Шаг `delete-set` (E5-S1, AC2): перезапись байтов носителя DS-строки и вставка
  // новой DS-строки. Оба отличаются от обычных записями tail'а: `UPDATE` трогает
  // только колонку `update`, а `INSERT` ставит оба флага литералами (0, 0).
  if (/UPDATE yjs_updates\s+SET "update" = \?/.test(sql)) {
    return 'delete-set';
  }

  if (/INSERT INTO yjs_updates[\s\S]*VALUES \(\?, \?, \?, \?, 0, 0\)/.test(sql)) {
    return 'delete-set';
  }

  if (/DELETE FROM yjs_updates/.test(sql)) {
    return 'delete';
  }

  if (sql.includes('SUM(length(state))')) {
    return 'budget';
  }

  return null;
}

/**
 * Драйвер-обёртка, который пишет трассу шагов.
 *
 * Обёртка нужна и внутренней транзакции: `run` внутри `tx` идёт через тот же
 * враппер, иначе трасса увидела бы только внешний вызов и ничего не доказала.
 */
export function tracingDriver(driver: SqlDriver, trace: string[]): SqlDriver {
  const wrap = (target: SqlDriver): SqlDriver => ({
    exec: (sql: string) => target.exec(sql),
    run: async (sql: string, params?: readonly SqlValue[]) => {
      const tag = traceTag(sql);

      if (tag !== null) {
        trace.push(tag);
      }

      await target.run(sql, params);
    },
    getAll: async <T>(sql: string, params?: readonly SqlValue[]) => {
      const tag = traceTag(sql);

      if (tag !== null) {
        trace.push(tag);
      }

      return target.getAll<T>(sql, params);
    },
    withExclusiveTransaction: <T>(task: (tx: SqlDriver) => Promise<T>) =>
      target.withExclusiveTransaction((tx) => task(wrap(tx))),
  });

  return {
    exec: (sql: string) => driver.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => driver.run(sql, params),
    getAll: <T>(sql: string, params?: readonly SqlValue[]) => driver.getAll<T>(sql, params),
    withExclusiveTransaction: async <T>(task: (tx: SqlDriver) => Promise<T>) => {
      trace.push('tx:begin');

      return driver.withExclusiveTransaction((tx) => task(wrap(tx)));
    },
  };
}

/**
 * Драйвер, который бросает на инструкции, совпавшей с шаблоном (AC4, AC8).
 *
 * Ошибка бросается **внутри** транзакции, поэтому проверяется не «функция
 * вернула ошибку», а настоящее поведение SQLite: `ROLLBACK` и состояние «до».
 * Шаблон проверяется и на записи, и на чтении: учёт объёма — это `SELECT`, и
 * падение учёта обязано откатывать компакцию так же, как падение записи.
 */
export function failingDriver(driver: SqlDriver, pattern: RegExp): SqlDriver {
  const wrap = (target: SqlDriver): SqlDriver => ({
    exec: (sql: string) => target.exec(sql),
    run: async (sql: string, params?: readonly SqlValue[]) => {
      if (pattern.test(sql)) {
        throw new Error('injected compaction failure');
      }

      await target.run(sql, params);
    },
    getAll: async <T>(sql: string, params?: readonly SqlValue[]) => {
      if (pattern.test(sql)) {
        throw new Error('injected compaction failure');
      }

      return target.getAll<T>(sql, params);
    },
    withExclusiveTransaction: <T>(task: (tx: SqlDriver) => Promise<T>) =>
      target.withExclusiveTransaction((tx) => task(wrap(tx))),
  });

  return {
    exec: (sql: string) => driver.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => driver.run(sql, params),
    getAll: <T>(sql: string, params?: readonly SqlValue[]) => driver.getAll<T>(sql, params),
    withExclusiveTransaction: <T>(task: (tx: SqlDriver) => Promise<T>) =>
      driver.withExclusiveTransaction((tx) => task(wrap(tx))),
  };
}

/**
 * Драйвер, который вставляет новый апдейт сразу после чтения pending (AC2).
 *
 * Это и есть «апдейт пришёл между получением DV и компакцией»: `getAll` отдаёт
 * строки, существовавшие на момент DV, и только потом хук пишет ещё одну. Её
 * номер — `maxSeq + 1`, поэтому она обязана остаться непокрытой.
 */
export function insertingAfterPendingDriver(
  driver: SqlDriver,
  insert: () => Promise<void>,
): SqlDriver {
  let inserted = false;

  const maybeInsert = async (sql: string): Promise<void> => {
    if (!inserted && /acked = 0 AND quarantined = 0/.test(sql)) {
      inserted = true;
      await insert();
    }
  };

  const wrap = (target: SqlDriver): SqlDriver => ({
    exec: (sql: string) => target.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => target.run(sql, params),
    getAll: async <T>(sql: string, params?: readonly SqlValue[]) => {
      const rows = await target.getAll<T>(sql, params);
      await maybeInsert(sql);

      return rows;
    },
    withExclusiveTransaction: <T>(task: (tx: SqlDriver) => Promise<T>) =>
      target.withExclusiveTransaction((tx) => task(wrap(tx))),
  });

  return {
    exec: (sql: string) => driver.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => driver.run(sql, params),
    // Внешний `getAll` перехватывается так же, как внутренний: чтение pending
    // идёт до транзакции, и хук обязан сработать именно на нём.
    getAll: async <T>(sql: string, params?: readonly SqlValue[]) => {
      const rows = await driver.getAll<T>(sql, params);
      await maybeInsert(sql);

      return rows;
    },
    withExclusiveTransaction: <T>(task: (tx: SqlDriver) => Promise<T>) =>
      driver.withExclusiveTransaction((tx) => task(wrap(tx))),
  };
}
