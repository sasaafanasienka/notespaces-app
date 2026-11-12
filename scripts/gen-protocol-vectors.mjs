#!/usr/bin/env node
/**
 * Генератор golden-векторов `src/protocol/golden/vectors.ts` (AC4, AD-44).
 *
 * Запускается вручную (`node scripts/gen-protocol-vectors.mjs`), в CI не
 * участвует; в CI участвует тест `goldenVectors.test.ts`, который собирает те же
 * векторы кодеком в памяти и требует байтового равенства с закоммиченными.
 *
 * Почему генератор собирает кадры сам, а не импортирует `src/protocol/*.ts`:
 * это независимая реализация конверта от контракта (frameType + varUint), а не
 * второй вызов того же кода. Если кодек разойдётся с контрактом, тест покажет
 * расхождение с байтами, снятыми этим скриптом. Скрипт намеренно зависит только
 * от `yjs`/`y-protocols` и не тянет RN/Expo.
 *
 * Версии закреплены контрактом 1.1.0: `yjs 13.6.33`, `y-protocols 1.0.7`.
 * Менять рецепт (clientID, порядок транзакций, состояние awareness) нельзя:
 * тест повторяет ровно его.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';

const GOLDEN_CLIENT_ID = 42;
const PEER_CLIENT_ID = 7;
const EMPTY_DOC_CLIENT_ID = 1;
const CONTENT = 'Hello, notespaces';

const OUTPUT_PATH = fileURLToPath(
  new URL('../src/protocol/golden/vectors.ts', import.meta.url),
);

/** clientID задаётся до первой транзакции: от него зависят байты апдейта. */
function createDocument(clientID) {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return doc;
}

function createContentDocument() {
  const doc = createDocument(GOLDEN_CLIENT_ID);
  const title = doc.getText('title');
  doc.transact(() => {
    title.insert(0, CONTENT);
  });
  return doc;
}

/** `SYNC`-кадр: frameType 0 и ровно один message sync-v1. */
function syncFrame(message) {
  return Uint8Array.from([0x00, ...message]);
}

/** `AWARENESS`-кадр: frameType 1 и ровно один awareness-update. */
function awarenessFrame(update) {
  return Uint8Array.from([0x01, ...update]);
}

/** `DURABLE_STATE_VECTOR`-кадр: frameType 2, varUint длина, байты. */
function lengthPrefixedFrame(typeCode, payload) {
  return Uint8Array.from([...varUint(typeCode), ...varUint(payload.length), ...payload]);
}

function varUint(value) {
  const bytes = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return bytes;
}

function buildSyncStep1Empty() {
  const doc = createDocument(EMPTY_DOC_CLIENT_ID);
  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep1(encoder, doc);
  return syncFrame(encoding.toUint8Array(encoder));
}

function buildSyncStep1NonEmpty() {
  const doc = createContentDocument();
  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep1(encoder, doc);
  return syncFrame(encoding.toUint8Array(encoder));
}

function buildSyncStep2() {
  const doc = createContentDocument();
  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep2(encoder, doc, new Uint8Array([0x00]));
  return syncFrame(encoding.toUint8Array(encoder));
}

function buildUpdate() {
  const doc = createContentDocument();
  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
  return syncFrame(encoding.toUint8Array(encoder));
}

function buildAwareness() {
  const doc = createDocument(GOLDEN_CLIENT_ID);
  const awareness = new Awareness(doc);

  try {
    // Клиент конструируется с пустым состоянием (clock 0), поэтому первая
    // установка поля даёт clock 1 — ровно как в контрактном описании.
    awareness.setLocalStateField('user', { name: 'notespaces', color: '#3366ff' });
    const update = encodeAwarenessUpdate(awareness, [GOLDEN_CLIENT_ID]);
    return awarenessFrame(update);
  } finally {
    // Без destroy() интервал awareness держит процесс (AC9).
    awareness.destroy();
    doc.destroy();
  }
}

function buildDurableStateVector() {
  const author = createDocument(PEER_CLIENT_ID);
  const items = author.getArray('items');
  const updates = [];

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

  // Три апдейта одного клиента → state vector `01 07 03`.
  return lengthPrefixedFrame(2, Y.encodeStateVector(receiver));
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

function formatVectorsModule(vectors) {
  const entries = Object.entries(vectors).map(
    ([name, bytes]) => `  ${name}: '${bytesToHex(bytes)}',`,
  );

  return [
    '/**',
    ' * Закоммиченные golden-векторы кодекa `notespaces-yjs-v1` (AC4, AD-44).',
    ' *',
    ' * Файл создан `scripts/gen-protocol-vectors.mjs` на `yjs 13.6.33` и',
    ' * `y-protocols 1.0.7`; вручную не редактируется. Перегенерация:',
    ' * `node scripts/gen-protocol-vectors.mjs`.',
    ' *',
    ' * `goldenVectors.test.ts` собирает те же векторы кодеком в памяти (те же',
    ' * clientID 42 / 7 и тот же порядок транзакций) и требует байтового',
    ' * равенства: расхождение с пиновыми библиотеками валит `npm run ci`.',
    ' *',
    ' * Байты — полные кадры: `frameType`, при необходимости varUint длина, payload.',
    ' */',
    '',
    'export const GOLDEN_VECTOR_HEX = {',
    ...entries,
    '} as const;',
    '',
    'export type GoldenVectorName = keyof typeof GOLDEN_VECTOR_HEX;',
    '',
  ].join('\n');
}

const vectors = {
  syncStep1Empty: buildSyncStep1Empty(),
  syncStep1NonEmpty: buildSyncStep1NonEmpty(),
  syncStep2: buildSyncStep2(),
  update: buildUpdate(),
  awareness: buildAwareness(),
  durableStateVector: buildDurableStateVector(),
};

writeFileSync(OUTPUT_PATH, formatVectorsModule(vectors), 'utf8');
console.log(`wrote ${OUTPUT_PATH}`);
for (const [name, bytes] of Object.entries(vectors)) {
  console.log(`  ${name}: ${bytesToHex(bytes)}`);
}
