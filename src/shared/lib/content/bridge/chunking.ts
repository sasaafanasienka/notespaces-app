/**
 * Чанки моста: нарезка по 262 144 Б исходных байт и сборка обратно (E4-S2; AD-27).
 *
 * Почему считаются исходные байты. `postMessage` несёт строку, но лимит задан
 * для бинарного апдейта: base64 раздувает данные на треть, и «чанк 256 KiB
 * base64» означал бы полезную нагрузку ~192 KiB. Здесь режется `Uint8Array` до
 * кодирования, а размер проверяется по его длине (AC1).
 *
 * Почему конец последовательности — отдельное сообщение. В конверте нет поля
 * для номера или длины, и это осознанно: порядок чанков — порядок доставки, а
 * конец — сообщение `end` того же конверта. Поэтому последовательности не
 * чередуются: сторона открывает одну и закрывает её `end`, а `end` без открытой
 * последовательности — типизированный отказ (`UNEXPECTED_SEQUENCE`).
 */

import { EDITOR_BRIDGE_CHUNK_BYTES } from '../../../config/editor';
import { PROTOCOL_LIMITS } from '../../../config/realtime';
import { encodeBridgeEnvelope, type EditorBridgeRejectionCode } from './envelope';

/** Типы, которые вообще можно передавать последовательностью. */
export type EditorBridgeSequenceType = 'document' | 'update';

/** Результат сборки: полный апдейт либо типизированный отказ. */
export type EditorBridgeAssembly =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly code: EditorBridgeRejectionCode };

/**
 * Режет апдейт на чанки не больше `EDITOR_BRIDGE_CHUNK_BYTES` исходных байт.
 *
 * Пустой апдейт даёт ноль чанков: последовательность из одного `end` — это
 * законный «пустой документ», и придумывать ему чанк из нуля байт незачем.
 */
export function splitIntoChunks(bytes: Uint8Array): readonly Uint8Array[] {
  if (bytes.length === 0) return [];

  const chunks: Uint8Array[] = [];

  for (let offset = 0; offset < bytes.length; offset += EDITOR_BRIDGE_CHUNK_BYTES) {
    chunks.push(bytes.subarray(offset, offset + EDITOR_BRIDGE_CHUNK_BYTES));
  }

  return chunks;
}

/**
 * Готовые строки для `postMessage`: чанки и отдельный `end`.
 *
 * Никакого батчинга: каждая последовательность — одно событие целиком (все её
 * сообщения подряд), поэтому потеря при убийстве WebView ограничена одним
 * обменом (AD-27).
 */
export function encodeBridgeSequence(
  type: EditorBridgeSequenceType,
  bytes: Uint8Array,
): readonly string[] {
  const messages = splitIntoChunks(bytes).map((chunk) => encodeBridgeEnvelope(type, chunk));

  messages.push(encodeBridgeEnvelope('end', new Uint8Array(0)));

  return messages;
}

/** Потолок одной последовательности: существующий лимит, второго числа нет. */
function sequenceLimit(type: EditorBridgeSequenceType): number {
  return type === 'document'
    ? PROTOCOL_LIMITS.maxEncodedDocumentBytes
    : PROTOCOL_LIMITS.maxEncodedUpdateBytes;
}

/** Сборщик одной последовательности: чанки в порядке доставки, `end` закрывает. */
export interface EditorBridgeSequence {
  /** Тип последовательности, открытой этим чанком. */
  readonly type: EditorBridgeSequenceType;
  /** Добавляет чанк; `false` — чанк переполнил потолок последовательности. */
  push(chunk: Uint8Array): boolean;
  /** Склеивает чанки; вызывать только после `push`, вернувшего `true`. */
  take(): Uint8Array;
}

/**
 * Открывает новую последовательность заданного типа.
 *
 * Потолок берётся из `PROTOCOL_LIMITS` (`maxEncodedDocumentBytes` для полного
 * состояния, `maxEncodedUpdateBytes` для апдейта): лимит документа и апдейта уже
 * решён контрактом, мост их не переписывает.
 */
export function createBridgeSequence(type: EditorBridgeSequenceType): EditorBridgeSequence {
  const limit = sequenceLimit(type);
  const chunks: Uint8Array[] = [];
  let total = 0;

  return {
    type,

    push(chunk: Uint8Array): boolean {
      total += chunk.length;
      if (total > limit) return false;

      chunks.push(chunk);

      return true;
    },

    take(): Uint8Array {
      const bytes = new Uint8Array(total);
      let offset = 0;

      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }

      return bytes;
    },
  };
}

/** Результат закрытия последовательности. */
export const EMPTY_SEQUENCE_BYTES = new Uint8Array(0);
