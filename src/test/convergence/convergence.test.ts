import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { decodeFrame, encodeClientFrame } from '../../protocol/frames';
import {
  SYNC_MESSAGE_TYPE,
  decodeSyncMessage,
  encodeSyncUpdate,
} from '../../protocol/sync';
import { bytesToHex } from '../../protocol/__tests__/contractFrames';
import { isEmptyUpdate } from '../../shared/lib/content/compaction/durableStateVector';
import { readIncomingUpdate } from '../../shared/lib/content/tail/incoming';
import { readNoteBody, type NoteBodyDocument } from '../../entities/note/model/noteBody';
import {
  LoopbackTransport,
  type LoopbackPeer,
  type LoopbackSchedule,
  type LoopbackStats,
} from './loopback';
import {
  CLOSE_CODE_CASES,
  closeCodeSummaryLine,
  expectedObservation,
  observeCloseCode,
  type CloseCodeObservation,
} from './closeCodeObservations';

/**
 * Сходимость двух независимых клиентов на настоящем кодеке (E3-S7, AC2; AD-44).
 *
 * Что здесь настоящего и что подменено:
 * - **настоящие** два `Y.Doc` с разными `clientID` и настоящий кодек S1:
 *   `encodeSyncUpdate` собирает `sync-v1`-сообщение, `encodeClientFrame` —
 *   кадр, `decodeFrame` разбирает кадр, `readIncomingUpdate` достаёт апдейт (как
 *   это делает контентный слой), `decodeSyncMessage` применяет сообщение к
 *   документу. Ни один байт не заменён «тестовым апдейтом»;
 * - **подменён** только транспорт: `LoopbackTransport` доставляет кадры по
 *   детерминированному расписанию (дубли, перестановки, задержки). Сети нет,
 *   таймеров нет — «тишина» наступает тогда, когда очередь пуста.
 *
 * Почему не два экземпляра движка S3. Движок не владеет документом (AD-27): его
 * кадровая часть — это ровно `encodeSyncUpdateFrame`/`readIncomingSync`, уже
 * покрытые тестами S3. Сходимость — свойство кодека и Yjs, поэтому здесь
 * вызывается тот же кодек напрямую; это делает сценарий детерминированным и не
 * добавляет в него тикеты, реестр и `epoch` (они к сходимости отношения не
 * имеют). Уточнение записано в отчёте стори.
 *
 * Замеры `[S3.2]` печатаются тестом (AC8) и перенесены в
 * `_bmad-output/implementation-artifacts/measurements.md` § S3.2; числа живут в
 * тесте, а не в отчёте.
 */

const CLIENT_A_ID = 1001;
const CLIENT_B_ID = 2002;
const EDITS_PER_CLIENT = 3;

/** Общая база: схема v1 с пустыми корнями — как её собирает контентный слой. */
function createBase(): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;

  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title');
  doc.getXmlFragment('body');

  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return state;
}

/** Один клиент: документ, свой state vector и счётчики кадров. */
class LoopbackClient {
  readonly doc: Y.Doc;
  readonly id: LoopbackPeer;

  updatesSent = 0;
  bytesSent = 0;
  updatesReceived = 0;
  bytesReceived = 0;

  private vector: Uint8Array;
  private readonly transport: LoopbackTransport;

  constructor(id: LoopbackPeer, clientID: number, base: Uint8Array, transport: LoopbackTransport) {
    this.id = id;
    this.transport = transport;
    this.doc = new Y.Doc();
    this.doc.clientID = clientID;
    Y.applyUpdate(this.doc, base);
    this.vector = Y.encodeStateVector(this.doc);
  }

  /** Правит `title` и `body` и отправляет один настоящий `SYNC`-кадр. */
  edit(piece: string): void {
    const title = this.doc.getText('title');
    title.insert(title.length, piece);

    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(piece)]);
    const body = this.doc.getXmlFragment('body');
    body.insert(body.length, [paragraph]);

    const update = Y.encodeStateAsUpdate(this.doc, this.vector);
    this.vector = Y.encodeStateVector(this.doc);

    const frame = encodeClientFrame({
      frameType: 'SYNC',
      payload: encodeSyncUpdate(update),
    });

    this.updatesSent += 1;
    this.bytesSent += update.length;
    this.transport.send(this.id, frame);
  }

  /** Принимает кадр другого клиента ровно так, как это сделал бы контентный слой. */
  receive(bytes: Uint8Array): void {
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });

    if (frame.frameType !== 'SYNC') {
      throw new Error(`loopback delivered ${frame.frameType}, expected SYNC`);
    }

    // Контентный слой сначала достаёт апдейт из `sync-v1`-сообщения (S4), затем
    // применяет сообщение к документу (S1) — здесь тот же порядок.
    const update = readIncomingUpdate(frame.payload);
    const result = decodeSyncMessage(frame.payload, this.doc, { origin: 'loopback' });

    if (result.messageType !== SYNC_MESSAGE_TYPE.UPDATE) {
      throw new Error(`loopback delivered sync message ${String(result.messageType)}`);
    }

    this.updatesReceived += 1;
    this.bytesReceived += update.length;
  }

  destroy(): void {
    this.doc.destroy();
  }
}

interface ScenarioResult {
  readonly stats: LoopbackStats;
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  readonly title: string;
  readonly body: NoteBodyDocument;
}

/** Нормализованное представление документа: без порядка операций и байтов. */
function readBody(client: LoopbackClient): NoteBodyDocument {
  return readNoteBody(client.doc.getXmlFragment('body'));
}

function expectConverged(a: LoopbackClient, b: LoopbackClient): void {
  // Состояния: одинаковый state vector — самое сильное утверждение о сходимости.
  expect(bytesToHex(Y.encodeStateVector(a.doc))).toBe(bytesToHex(Y.encodeStateVector(b.doc)));

  expect(a.doc.getText('title').toString()).toBe(b.doc.getText('title').toString());

  const bodyA = readBody(a);
  const bodyB = readBody(b);
  expect(bodyA).toEqual(bodyB);
  // Чужого в документе нет: все блоки — параграфы схемы v1.
  expect(bodyA.warnings).toEqual([]);
  expect(bodyA.blocks).toHaveLength(EDITS_PER_CLIENT * 2);

  expect(a.doc.getMap('meta').toJSON()).toEqual(b.doc.getMap('meta').toJSON());

  // `diffUpdate` пуст в обе стороны: ни структур, ни удалений (см. isEmptyUpdate
  // о каноническом «пустом» update из двух байтов).
  expect(isEmptyUpdate(Y.diffUpdate(Y.encodeStateAsUpdate(a.doc), Y.encodeStateVector(b.doc)))).toBe(
    true,
  );
  expect(isEmptyUpdate(Y.diffUpdate(Y.encodeStateAsUpdate(b.doc), Y.encodeStateVector(a.doc)))).toBe(
    true,
  );
}

/**
 * Прогоняет сценарий: две независимые правки, доставка по расписанию, проверка
 * сходимости и печать чисел `[S3.2]`.
 */
function runScenario(name: string, schedule: LoopbackSchedule): ScenarioResult {
  const base = createBase();
  const transport = new LoopbackTransport();
  const a = new LoopbackClient('a', CLIENT_A_ID, base, transport);
  const b = new LoopbackClient('b', CLIENT_B_ID, base, transport);

  try {
    for (let step = 0; step < EDITS_PER_CLIENT; step += 1) {
      a.edit(`A${String(step)}`);
      b.edit(`B${String(step)}`);
    }

    const bytesBefore = a.bytesSent + b.bytesSent;
    expect(transport.pending).toBe(EDITS_PER_CLIENT * 2);

    // До доставки состояния обязаны различаться: иначе проверялась бы пустая
    // сходимость «два одинаковых документа».
    expect(a.doc.getText('title').toString()).not.toBe(b.doc.getText('title').toString());

    const stats = transport.deliverAll((frame) => {
      const target = frame.from === 'a' ? b : a;
      target.receive(frame.bytes);
    }, schedule);

    expect(transport.pending).toBe(0);
    expectConverged(a, b);

    const title = a.doc.getText('title').toString();
    const body = readBody(a);
    const bytesAfter = Y.encodeStateAsUpdate(a.doc).length + Y.encodeStateAsUpdate(b.doc).length;

    // Все правки дошли: ни одна не потерялась в дублях/перестановках/задержках.
    for (let step = 0; step < EDITS_PER_CLIENT; step += 1) {
      expect(title).toContain(`A${String(step)}`);
      expect(title).toContain(`B${String(step)}`);
    }

    console.log(
      `[S3.2] ${JSON.stringify({
        scenario: name,
        frames: stats.framesSent,
        delivered: stats.delivered,
        duplicates: stats.duplicates,
        reorders: stats.reorders,
        delays: stats.delays,
        updatesBefore: a.updatesSent + b.updatesSent,
        updatesAfter: a.updatesReceived + b.updatesReceived,
        bytesBefore,
        bytesAfter,
        titleLength: title.length,
        blocks: body.blocks.length,
        pending: transport.pending,
      })}`,
    );

    return { stats, bytesBefore, bytesAfter, title, body };
  } finally {
    a.destroy();
    b.destroy();
  }
}

describe('AC2: two clients converge after duplicate/reorder/delay', () => {
  it('converges when every frame is duplicated', () => {
    const result = runScenario('duplicate', { duplicateEvery: 1 });

    expect(result.stats.duplicates).toBeGreaterThan(0);
    expect(result.stats.reorders).toBe(0);
    expect(result.stats.delays).toBe(0);
    // Дубль — это две доставки одного кадра, а не два разных кадра.
    expect(result.stats.delivered).toBe(result.stats.framesSent * 2);
  });

  it('converges when frames arrive out of order', () => {
    const result = runScenario('reorder', { reorderEvery: 1 });

    expect(result.stats.reorders).toBeGreaterThan(0);
    expect(result.stats.duplicates).toBe(0);
    expect(result.stats.delays).toBe(0);
  });

  it('converges when frames are delayed', () => {
    const result = runScenario('delay', { delayEvery: 2, delayDepth: 2 });

    expect(result.stats.delays).toBeGreaterThan(0);
    expect(result.stats.duplicates).toBe(0);
    expect(result.stats.reorders).toBe(0);
  });

  it('converges when duplicates, reorders and delays happen together', () => {
    const result = runScenario('combined', {
      duplicateEvery: 3,
      reorderEvery: 2,
      delayEvery: 4,
      delayDepth: 1,
    });

    expect(result.stats.duplicates).toBeGreaterThan(0);
    expect(result.stats.reorders).toBeGreaterThan(0);
    expect(result.stats.delays).toBeGreaterThan(0);
  });

  it('runs with the network globals forbidden (AC7)', () => {
    // setup-файл подменяет глобалы бросающими функциями, поэтому сценарии выше
    // физически не могли сходить в сеть. Здесь это зафиксировано явно: доступ к
    // `fetch`/`WebSocket` в тестах запрещён, а `FakeWebSocket` передаётся
    // аргументом движка, а не подставляется в глобал.
    expect(() => globalThis['fetch']('https://example.invalid')).toThrow(
      /Network access is disabled in tests/,
    );
    expect(() => Reflect.construct(globalThis.WebSocket, ['wss://example.invalid'])).toThrow(
      /Network access is disabled in tests/,
    );
  });

  it('prints the close-code retry and ticket-POST numbers (AC8)', async () => {
    // AC8 называет одну команду (`npx vitest run src/test/convergence`) для всех
    // чисел `[S3.2]`, поэтому таблица кодов исполняется и здесь — тем же
    // сценарием, что и в `closeCodeTable.test.ts` (один источник — `closeCodeObservations.ts`).
    const observations: CloseCodeObservation[] = [];

    for (const spec of CLOSE_CODE_CASES) {
      observations.push(await observeCloseCode(spec));
    }

    for (const [index, spec] of CLOSE_CODE_CASES.entries()) {
      expect(observations[index]).toMatchObject(expectedObservation(spec));
    }

    console.log(closeCodeSummaryLine(observations));
  });
});
