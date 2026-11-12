import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  createAwareness,
  destroyAwareness,
  encodeAwareness,
  applyAwareness,
} from '../awareness';
import { encodeDurableStateVector } from '../durableStateVector';
import { decodeFrame, encodeFrame, type FrameDirection } from '../frames';
import { GOLDEN_VECTOR_HEX, type GoldenVectorName } from '../golden/vectors';
import { decodeSyncMessage, encodeSyncStep1, encodeSyncStep2, encodeSyncUpdate } from '../sync';
import { bytesToHex, hexToBytes } from './contractFrames';

/**
 * Собственные golden-векторы (AC4, AD-44).
 *
 * Байты в `golden/vectors.ts` сняты `scripts/gen-protocol-vectors.mjs` на
 * `yjs 13.6.33` + `y-protocols 1.0.7`. Здесь те же векторы собираются кодеком в
 * памяти — те же clientID, тот же порядок транзакций — и сравниваются
 * побайтово. Если `yjs`, `y-protocols` или кодек разойдутся с закоммиченными
 * байтами, падает `npm run ci`, а не staging.
 *
 * Дополнительно каждый кадр проходит round-trip: `decode()` → `encode()` даёт
 * исходные байты, а для sync и awareness ещё и смысловой round-trip (применить
 * и собрать заново).
 */

const GOLDEN_CLIENT_ID = 42;
const PEER_CLIENT_ID = 7;
const EMPTY_DOC_CLIENT_ID = 1;
const CONTENT = 'Hello, notespaces';

const DIRECTIONS: Record<GoldenVectorName, FrameDirection> = {
  syncStep1Empty: 'client-to-server',
  syncStep1NonEmpty: 'client-to-server',
  syncStep2: 'client-to-server',
  update: 'client-to-server',
  awareness: 'client-to-server',
  durableStateVector: 'server-to-client',
};

function createDocument(clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return doc;
}

function createContentDocument(): Y.Doc {
  const doc = createDocument(GOLDEN_CLIENT_ID);
  doc.transact(() => {
    doc.getText('title').insert(0, CONTENT);
  });
  return doc;
}

function buildSyncStep1Empty(): Uint8Array {
  const doc = createDocument(EMPTY_DOC_CLIENT_ID);
  return encodeFrame(
    { frameType: 'SYNC', payload: encodeSyncStep1(doc) },
    { direction: 'client-to-server' },
  );
}

function buildSyncStep1NonEmpty(): Uint8Array {
  const doc = createContentDocument();
  return encodeFrame(
    { frameType: 'SYNC', payload: encodeSyncStep1(doc) },
    { direction: 'client-to-server' },
  );
}

function buildSyncStep2(): Uint8Array {
  const doc = createContentDocument();
  return encodeFrame(
    { frameType: 'SYNC', payload: encodeSyncStep2(doc, new Uint8Array([0x00])) },
    { direction: 'client-to-server' },
  );
}

function buildUpdate(): Uint8Array {
  const doc = createContentDocument();
  return encodeFrame(
    { frameType: 'SYNC', payload: encodeSyncUpdate(Y.encodeStateAsUpdate(doc)) },
    { direction: 'client-to-server' },
  );
}

function buildAwareness(): Uint8Array {
  const doc = createDocument(GOLDEN_CLIENT_ID);
  const awareness = createAwareness(doc);

  try {
    awareness.setLocalStateField('user', { name: 'notespaces', color: '#3366ff' });
    return encodeFrame(
      { frameType: 'AWARENESS', payload: encodeAwareness(awareness) },
      { direction: 'client-to-server' },
    );
  } finally {
    destroyAwareness(awareness);
    doc.destroy();
  }
}

function buildDurableStateVector(): Uint8Array {
  const author = createDocument(PEER_CLIENT_ID);
  const items = author.getArray('items');
  const updates: Uint8Array[] = [];

  for (const value of ['a', 'b', 'c']) {
    const before = Y.encodeStateVector(author);
    author.transact(() => {
      items.push([value]);
    });
    updates.push(Y.encodeStateAsUpdate(author, before));
  }

  const receiver = createDocument(EMPTY_DOC_CLIENT_ID);
  for (const update of updates) {
    Y.applyUpdate(receiver, update);
  }

  return encodeDurableStateVector(Y.encodeStateVector(receiver));
}

function buildVectors(): Record<GoldenVectorName, Uint8Array> {
  return {
    syncStep1Empty: buildSyncStep1Empty(),
    syncStep1NonEmpty: buildSyncStep1NonEmpty(),
    syncStep2: buildSyncStep2(),
    update: buildUpdate(),
    awareness: buildAwareness(),
    durableStateVector: buildDurableStateVector(),
  };
}

const CREATED_AWARENESSES: Array<ReturnType<typeof createAwareness>> = [];

afterEach(() => {
  for (const awareness of CREATED_AWARENESSES.splice(0)) {
    destroyAwareness(awareness);
  }
});

describe('golden vectors (AC4)', () => {
  const rebuilt = buildVectors();

  it('regenerates every committed vector byte-for-byte', () => {
    expect(Object.keys(rebuilt).sort()).toEqual(Object.keys(GOLDEN_VECTOR_HEX).sort());

    for (const name of Object.keys(GOLDEN_VECTOR_HEX) as GoldenVectorName[]) {
      expect(bytesToHex(rebuilt[name]), `${name} golden bytes`).toBe(GOLDEN_VECTOR_HEX[name]);
    }
  });

  it('keeps the vector bytes stable in size and frame type', () => {
    const expectedTypes: Record<GoldenVectorName, string> = {
      syncStep1Empty: 'SYNC',
      syncStep1NonEmpty: 'SYNC',
      syncStep2: 'SYNC',
      update: 'SYNC',
      awareness: 'AWARENESS',
      durableStateVector: 'DURABLE_STATE_VECTOR',
    };

    for (const name of Object.keys(GOLDEN_VECTOR_HEX) as GoldenVectorName[]) {
      const bytes = hexToBytes(GOLDEN_VECTOR_HEX[name]);
      const frame = decodeFrame(bytes, { direction: DIRECTIONS[name] });
      expect(frame.frameType, `${name} frame type`).toBe(expectedTypes[name]);
      expect(bytes.length).toBeGreaterThan(0);
    }
  });

  it('round-trips every frame through decode() and encode()', () => {
    for (const name of Object.keys(GOLDEN_VECTOR_HEX) as GoldenVectorName[]) {
      const bytes = hexToBytes(GOLDEN_VECTOR_HEX[name]);
      const direction = DIRECTIONS[name];
      const frame = decodeFrame(bytes, { direction });

      expect(bytesToHex(encodeFrame(frame, { direction })), `${name} round-trip`).toBe(
        GOLDEN_VECTOR_HEX[name],
      );
    }
  });

  it('round-trips the sync-step-2 update through a document', () => {
    const bytes = hexToBytes(GOLDEN_VECTOR_HEX.syncStep2);
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('SYNC');

    const target = createDocument(EMPTY_DOC_CLIENT_ID);
    if (frame.frameType === 'SYNC') {
      decodeSyncMessage(frame.payload, target, { origin: 'golden' });
    }

    expect(target.getText('title').toString()).toBe(CONTENT);

    const reencoded = encodeFrame(
      { frameType: 'SYNC', payload: encodeSyncStep2(target, new Uint8Array([0x00])) },
      { direction: 'client-to-server' },
    );
    expect(bytesToHex(reencoded)).toBe(GOLDEN_VECTOR_HEX.syncStep2);
  });

  it('round-trips the update through a document', () => {
    const bytes = hexToBytes(GOLDEN_VECTOR_HEX.update);
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('SYNC');

    const target = createDocument(EMPTY_DOC_CLIENT_ID);
    if (frame.frameType === 'SYNC') {
      decodeSyncMessage(frame.payload, target, { origin: 'golden' });
    }

    const reencoded = encodeFrame(
      { frameType: 'SYNC', payload: encodeSyncUpdate(Y.encodeStateAsUpdate(target)) },
      { direction: 'client-to-server' },
    );
    expect(bytesToHex(reencoded)).toBe(GOLDEN_VECTOR_HEX.update);
  });

  it('round-trips the awareness update through a peer', () => {
    const bytes = hexToBytes(GOLDEN_VECTOR_HEX.awareness);
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('AWARENESS');

    const peerDoc = createDocument(43);
    const peer = createAwareness(peerDoc);
    CREATED_AWARENESSES.push(peer);

    if (frame.frameType === 'AWARENESS') {
      applyAwareness(peer, frame.payload, 'golden');
    }

    expect(peer.getStates().get(GOLDEN_CLIENT_ID)).toEqual({
      user: { name: 'notespaces', color: '#3366ff' },
    });

    const reencoded = encodeFrame(
      { frameType: 'AWARENESS', payload: encodeAwareness(peer, [GOLDEN_CLIENT_ID]) },
      { direction: 'client-to-server' },
    );
    expect(bytesToHex(reencoded)).toBe(GOLDEN_VECTOR_HEX.awareness);
  });

  it('re-encodes the durable state vector from its bytes', () => {
    const bytes = hexToBytes(GOLDEN_VECTOR_HEX.durableStateVector);
    const frame = decodeFrame(bytes, { direction: 'server-to-client' });
    expect(frame.frameType).toBe('DURABLE_STATE_VECTOR');

    expect(
      bytesToHex(
        encodeFrame(
          {
            frameType: 'DURABLE_STATE_VECTOR',
            payload: frame.frameType === 'DURABLE_STATE_VECTOR' ? frame.payload : new Uint8Array(),
          },
          { direction: 'server-to-client' },
        ),
      ),
    ).toBe(GOLDEN_VECTOR_HEX.durableStateVector);
  });

  it('starts sync-step-1 from an empty state vector and has content after one edit', () => {
    const empty = hexToBytes(GOLDEN_VECTOR_HEX.syncStep1Empty);
    const filled = hexToBytes(GOLDEN_VECTOR_HEX.syncStep1NonEmpty);

    // 00 | subtype 0 | length 1 | state vector 00
    expect([...empty]).toEqual([0x00, 0x00, 0x01, 0x00]);
    // Непустой state vector клиента 42: 01 2a 11 (17 символов контента).
    expect([...filled.subarray(2)]).toEqual([0x03, 0x01, 0x2a, 0x11]);
    expect(bytesToHex(filled)).not.toBe(bytesToHex(empty));
  });
});
