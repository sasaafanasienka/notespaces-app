/**
 * Замер стоимости локальной правки (E4-S3, NFR8, риск R4; AD-5, AD-26, AD-27).
 *
 * Что и зачем. С E4-S3 каждая правка зеркала проходит один и тот же путь:
 * `Y.applyUpdate` → строка в `yjs_updates` → `sendUpdate`, а на зеркальной
 * стороне — base64-мост чанками. До этой стори числа были только у полного
 * кодирования документа (§ G.1); здесь меряется то, что стоит каждая правка.
 *
 * Числа печатаются одной строкой `[E4-S3] …` и переносятся в `measurements.md`
 * из прогона, а не из головы. Тест проверяет **инварианты**, а не конкретное
 * число: строк ровно столько, сколько правок, все они `acked = 0`, каждый апдейт
 * ушёл в сокет один раз, а отказ по лимиту не пишет ни строки. Длительности
 * зависят от машины и диска, поэтому проверяется только их неотрицательность.
 *
 * Команда прогона (она же в `measurements.md`):
 * `npx vitest run src/shared/lib/content/tail --reporter=verbose`.
 *
 * Чего тест не делает: не печатает ни текста заметки, ни байтов апдейта, ни
 * base64 (AD-39) — только длины, счётчики и время. Сети и устройства нет.
 */

import { performance } from 'node:perf_hooks';

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { TITLE_DEBOUNCE_MS } from '@/shared/config';
import { PROTOCOL_LIMITS } from '@/shared/config';
import { encodeBridgeSequence } from '@/shared/lib/content/bridge';
import { encodeSyncUpdateFrame } from '@/shared/lib/realtime';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import type { TitleWriter } from '../../title/titleWriter';
import { commitLocalUpdate } from '../outgoing';
import { readTail } from '../tailRepository';

/** Сколько правок в сессии: столько же строк должно появиться в хвосте. */
const EDITS = 100;

/** Блоков в документе: близко к реальной заметке на несколько экранов. */
const BLOCKS = 120;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Писатель заголовка без таймеров: замер про персист и кадр, а не про окно. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule() {
      // Замеряем путь правки, а не окно дебаунса.
    },
    async flush() {
      // Отложенной записи нет.
    },
    dispose() {
      // Убирать нечего.
    },
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;

  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function maximum(values: readonly number[]): number {
  return values.reduce((top, value) => Math.max(top, value), 0);
}

/** Документ схемы v1: заголовок и `BLOCKS` блоков текста. */
function createDocument(): Y.Doc {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, 'Замер локальной правки');

  const body = doc.getXmlFragment('body');

  doc.transact(() => {
    for (let index = 0; index < BLOCKS; index += 1) {
      const heading = index % 8 === 0;
      const element = new Y.XmlElement(heading ? 'heading' : 'paragraph');

      if (heading) {
        (element as unknown as Y.XmlElement<{ level: number }>).setAttribute('level', 1);
      }

      const text = new Y.XmlText();
      text.insert(0, `Блок ${String(index)}. ${'Печать и форматирование. '.repeat(5)}`);
      element.insert(0, [text]);
      body.insert(body.length, [element]);
    }
  });

  return doc;
}

/** Зеркало: свой `clientID` и та же схема, что у нативного документа. */
function createMirror(native: Y.Doc): Y.Doc {
  const mirror = new Y.Doc();
  mirror.clientID = 9_001;
  Y.applyUpdate(mirror, Y.encodeStateAsUpdate(native));

  return mirror;
}

describe('E4-S3 — стоимость правки: база, кадр и base64-мост (NFR8)', () => {
  it('prints [E4-S3] numbers of one session of 100 local edits', async () => {
    const database = await openDatabase();
    const native = createDocument();
    const mirror = createMirror(native);

    const updateBytes: number[] = [];
    const frameBytes: number[] = [];
    const bridgeMessages: number[] = [];
    const bridgeChars: number[] = [];
    const encodeMs: number[] = [];
    const bridgeMs: number[] = [];
    const commitMs: number[] = [];
    const sendBytes: number[] = [];

    let sends = 0;
    let vector = Y.encodeStateVector(mirror);

    for (let index = 0; index < EDITS; index += 1) {
      // Правка в зеркале так, как её делает редактор: каждая — своя транзакция.
      const block = mirror.getXmlFragment('body').get(index % BLOCKS) as Y.XmlElement;
      const text = block.get(0) as Y.XmlText;

      text.insert(text.length, index % 3 === 0 ? '!' : '.');

      let started = performance.now();
      const update = Y.encodeStateAsUpdate(mirror, vector);
      encodeMs.push(performance.now() - started);

      vector = Y.encodeStateVector(mirror);

      started = performance.now();
      const messages = encodeBridgeSequence('update', update);
      bridgeMs.push(performance.now() - started);

      const frame = encodeSyncUpdateFrame(update);

      updateBytes.push(update.length);
      frameBytes.push(frame.length);
      bridgeMessages.push(messages.length);
      bridgeChars.push(messages.reduce((total, message) => total + message.length, 0));

      started = performance.now();
      await commitLocalUpdate(
        {
          noteId: 'note-1',
          generation: 1,
          update,
          doc: native,
          send: (bytes: Uint8Array) => {
            sends += 1;
            sendBytes.push(bytes.length);

            return true;
          },
        },
        {
          openDatabase: async () => ({ driver: database.driver }),
          titleWriter: inertTitleWriter(),
        },
      );
      commitMs.push(performance.now() - started);
    }

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 1 });

    // Полное кодирование документа: его платит входящий путь, а локальный — нет.
    const fullEncode: number[] = [];
    let documentBytes = 0;

    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      documentBytes = Y.encodeStateAsUpdate(native).length;
      fullEncode.push(performance.now() - started);
    }

    // Отказ по лимиту: строка не пишется и байт в сокет не уходит.
    const rowsBefore = rows.length;
    const sendsBefore = sends;
    const rejected = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1);
    let rejectedMs = 0;
    let rejectedCode = 'none';

    try {
      const started = performance.now();
      await commitLocalUpdate(
        {
          noteId: 'note-1',
          generation: 1,
          update: rejected,
          send: () => {
            sends += 1;

            return true;
          },
        },
        {
          openDatabase: async () => ({ driver: database.driver }),
          titleWriter: inertTitleWriter(),
        },
      );
      rejectedMs = performance.now() - started;
    } catch (error) {
      rejectedCode = (error as { code?: string }).code ?? 'unknown';
    }

    const rowsAfter = await readTail(database.driver, { noteId: 'note-1', generation: 1 });

    const textBytes = (native.getXmlFragment('body').toString() ?? '').length;

    console.log(
      `[E4-S3] ${JSON.stringify({
        edits: EDITS,
        blocks: BLOCKS,
        documentBytes,
        textChars: textBytes,
        updateBytesMedian: median(updateBytes),
        updateBytesMax: maximum(updateBytes),
        frameBytesMedian: median(frameBytes),
        bridgeMessagesMedian: median(bridgeMessages),
        bridgeCharsMedian: median(bridgeChars),
        encodeMsMedian: Number(median(encodeMs).toFixed(3)),
        bridgeMsMedian: Number(median(bridgeMs).toFixed(3)),
        commitMsMedian: Number(median(commitMs).toFixed(3)),
        commitMsMax: Number(maximum(commitMs).toFixed(3)),
        fullEncodeMsMedian: Number(median(fullEncode).toFixed(3)),
        titleDebounceMs: TITLE_DEBOUNCE_MS,
        rows: rows.length,
        rowsUnacked: rows.filter((row) => !row.acked).length,
        sendCalls: sendsBefore,
        rejectedLimitBytes: PROTOCOL_LIMITS.maxEncodedUpdateBytes,
        rejectedCode,
        rejectedRowsAdded: rowsAfter.length - rowsBefore,
        rejectedSendCalls: sends - sendsBefore,
        rejectedMs: Number(rejectedMs.toFixed(3)),
        straySendBytes: sendBytes.length - EDITS,
      })}`,
    );

    // Инварианты AC1/AC2/AC3, а не числа из головы.
    expect(rows).toHaveLength(EDITS);
    expect(rows.every((row) => !row.acked)).toBe(true);
    expect(sendsBefore).toBe(EDITS);
    // Каждый апдейт ушёл в сокет ровно один раз и целиком.
    expect(sendBytes).toHaveLength(EDITS);
    expect(sendBytes.every((bytes, index) => bytes === updateBytes[index])).toBe(true);
    // Мост не батчит: одна последовательность на транзакцию, конец — отдельным
    // сообщением, поэтому сообщений всегда «чанки + end».
    expect(bridgeMessages.every((count) => count >= 2)).toBe(true);
    // Кадр и апдейт далеки от потолков контракта: второй константы не нужно.
    expect(maximum(frameBytes)).toBeLessThan(PROTOCOL_LIMITS.maxInboundFrameBytes);
    expect(maximum(updateBytes)).toBeLessThan(PROTOCOL_LIMITS.maxEncodedUpdateBytes);

    // Отказ типизирован и ничего не записал.
    expect(rejectedCode).toBe('MESSAGE_TOO_LARGE');
    expect(rowsAfter).toHaveLength(EDITS);
    expect(sends).toBe(EDITS);
    expect(rejectedMs).toBeGreaterThanOrEqual(0);
    expect(median(commitMs)).toBeGreaterThanOrEqual(0);
    expect(fullEncode[0]).toBeGreaterThanOrEqual(0);

    native.destroy();
    mirror.destroy();
  });
});
