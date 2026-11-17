/**
 * Правка из зеркала целиком: `Y.Text('title')` → `yjs_updates` → кадр →
 * `notes.title` (E4-S3, AC1, AC2, AC4; AD-5, AD-26, AD-27, AD-34).
 *
 * Почему этот тест лежит в `src/test`, а не рядом с контроллером. Цепочка
 * пересекает три слоя: контроллер открытой заметки (`entities/note`), координатор
 * правки и писатель заголовка (контентный слой) и настоящую SQLite. Правила FSD
 * запрещают `entities` ходить во внутренние модули `shared/lib` (Steiger
 * `fsd/no-public-api-sidestep`), а `src/test` — не слой FSD, поэтому здесь
 * проверяется именно стык: тот же документ, тот же дебаунс 300 мс и тот же сигнал
 * списку, что в приложении.
 *
 * Чего здесь нет: сети, WebView и реальных таймеров. Сокет — фейковый handle,
 * время — фейковые таймеры (NFR2). Текста заметки в выводе нет (AD-39).
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNoteSession, type NoteSessionDeps } from '../../entities/note/model/noteSession';
import { TITLE_DEBOUNCE_MS } from '../../shared/config';
import { commitLocalUpdate } from '../../shared/lib/content/tail/outgoing';
import {
  createTitleWriter,
  subscribeTitleWrites,
} from '../../shared/lib/content/title/titleWriter';
import type { RealtimeHandle, RealtimeTarget } from '../../shared/lib/realtime';
import { insertMany, type Db } from '../../shared/lib/storage';
import { openTestDatabase } from '../database';

const NOTE_ID = 'e4-s3-note';
const GENERATION = 7;

let db: Db | undefined;
let unsubscribeTitles: (() => void) | undefined;

afterEach(async () => {
  vi.useRealTimers();
  unsubscribeTitles?.();
  unsubscribeTitles = undefined;
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

async function readTitle(database: Db): Promise<string | null> {
  const rows = await database.driver.getAll<{ title: string | null }>(
    'SELECT title FROM notes WHERE id = ?',
    [NOTE_ID],
  );

  return rows[0]?.title ?? null;
}

async function readRows(database: Db): Promise<readonly { seq: number; acked: boolean }[]> {
  const rows = await database.driver.getAll<{ seq: number; acked: number }>(
    'SELECT seq, acked FROM yjs_updates WHERE note_id = ? AND generation = ? ORDER BY seq',
    [NOTE_ID, GENERATION],
  );

  return rows.map((row) => ({ seq: row.seq, acked: row.acked === 1 }));
}

/** Документ заметки схемы v1: `meta`, заголовок и один абзац. */
function createNoteDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title').insert(0, 'Старый заголовок');

  const body = doc.getXmlFragment('body');
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'абзац');
  paragraph.insert(0, [text]);
  body.insert(0, [paragraph]);

  return doc;
}

interface SessionHarness {
  readonly controller: ReturnType<typeof createNoteSession>;
  readonly doc: Y.Doc;
  readonly sends: Uint8Array[];
  readonly opens: number;
}

/** Контроллер с настоящим координатором правки и фейковым сокетом. */
async function createHarness(database: Db, titleWriter: ReturnType<typeof createTitleWriter>): Promise<SessionHarness> {
  const doc = createNoteDocument();
  const sends: Uint8Array[] = [];
  let opens = 0;

  const deps: NoteSessionDeps = {
    readNote: async () => ({ noteId: NOTE_ID, noteType: 'TEXT', generation: GENERATION }),
    readAvailability: async () => ({ state: 'loaded', reason: null }),
    openDocument: async () => doc,
    receiveUpdate: async () => undefined,
    // E6-S7: DV запоминается для шага компакции сессии, а не компактится здесь.
    recordDurableStateVector: () => undefined,
    commitLocalUpdate: (input) =>
      commitLocalUpdate(input, {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter,
      }),
    realtime: {
      open: (input): RealtimeHandle => {
        opens += 1;

        return {
          userId: input.userId,
          noteId: input.noteId,
          epoch: input.getEpoch(),
          generation: GENERATION,
          getStatus: () => ({ status: 'connected', attempt: 0, nextDelayMs: null, lastError: null }),
          subscribeStatus: () => () => undefined,
          statusListenerCount: 0,
          getAwareness: () => new Map(),
          // E10-S2: новый метод интерфейса RealtimeHandle; заглушка обязана его
          // реализовать — иначе TypeScript не примет handle.
          subscribeAwareness: () => () => undefined,
          sendUpdate: (update: Uint8Array) => {
            sends.push(update);

            return true;
          },
        };
      },
      close: (_target: RealtimeTarget): void => undefined,
    },
    ticketProvider: {
      request: async () => ({
        socketUrl: 'wss://realtime.test/v1/realtime?ticket=test',
        noteGeneration: GENERATION,
      }),
    },
    getEpoch: () => 1,
    setOpenNoteId: () => undefined,
  };

  const controller = createNoteSession(deps);

  await controller.activate({
    userId: 'u1',
    noteId: NOTE_ID,
    epoch: 1,
    sessionState: 'AUTHENTICATED',
  });

  return { controller, doc, sends, opens };
}

describe('E4-S3: правка заголовка из зеркала доходит до колонки и до списка (AC1, AC4)', () => {
  it('пишет строку и кадр, а notes.title пересчитывает через 300 мс', async () => {
    const database = await openDatabase();
    await insertMany(database.driver, [
      {
        id: NOTE_ID,
        workspaceId: 'ws-test',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: GENERATION,
        version: 1,
        updatedAt: '2026-11-13T00:00:00.000Z',
      },
    ]);

    const writer = createTitleWriter({ openDatabase: async () => ({ driver: database.driver }) });
    const written: string[] = [];
    unsubscribeTitles = subscribeTitleWrites((noteId, title) => {
      written.push(`${noteId}:${title ?? 'null'}`);
    });

    const harness = await createHarness(database, writer);

    // Заголовок меняется в зеркале — чужой `clientID`, как у WebView.
    const mirror = new Y.Doc();
    mirror.clientID = 7_777;
    Y.applyUpdate(mirror, Y.encodeStateAsUpdate(harness.doc));
    const vector = Y.encodeStateVector(mirror);
    const title = mirror.getText('title');
    title.delete(0, title.length);
    title.insert(0, 'Новый заголовок');
    const update = Y.encodeStateAsUpdate(mirror, vector);
    mirror.destroy();

    vi.useFakeTimers();

    harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    // Правка ушла тем же путём, что и тело: строка в хвосте, затем кадр.
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);
    expect(harness.sends).toHaveLength(1);
    expect(harness.doc.getText('title').toString()).toBe('Новый заголовок');
    // Владелец контента не сместился: сокет открыт один раз (AD-27, AD-33).
    expect(harness.opens).toBe(1);

    // До окна дебаунса колонка не тронута (AD-26): её пишет только контентный
    // слой, и только после 300 мс.
    expect(await readTitle(database)).toBeNull();

    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS - 1);
    expect(await readTitle(database)).toBeNull();

    vi.advanceTimersByTime(1);
    await writer.flush();

    expect(await readTitle(database)).toBe('Новый заголовок');
    // Список видит изменение не позже окна дебаунса: сигнал — после записи.
    expect(written).toEqual([`${NOTE_ID}:Новый заголовок`]);

    writer.dispose();
    harness.controller.deactivate();
  });
});
