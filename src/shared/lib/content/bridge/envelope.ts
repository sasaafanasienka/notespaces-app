/**
 * Конверт моста `{v, type, b64}` — сборка и разбор (E4-S2; AD-27, AD-38, AD-43).
 *
 * Почему конверт, а не «просто строка». `postMessage` принимает только строку,
 * поэтому бинарный апдейт кодируется в канонический base64
 * (`../codec/base64.ts`, RFC 4648 §4) и сопровождается версией и типом. Конверт
 * ровно из трёх полей: `v`, `type`, `b64`. Поле сверх этих трёх — уже не наш
 * документ, а чужая договорённость, и принимать его молча значило бы согласиться
 * на неизвестный протокол.
 *
 * Почему отказы типизированы. AD-38: неизвестное не маппится в известное.
 * Разбор возвращает код, а не строку и не исключение наружу: вызывающий (мост,
 * виджет) не разбирает текст ошибки и не пишет в лог ни байтов, ни base64
 * (AD-39). Коды:
 *
 * - `UNSUPPORTED` — чужой `v` или неизвестный `type`;
 * - `MALFORMED` — не объект, лишние/недостающие поля, `b64` не строка, не JSON;
 * - `MALFORMED_BASE64` — кодек отверг строку (алфавит, паддинг, хвостовые биты);
 * - `CHUNK_TOO_LARGE` — чанк больше `EDITOR_BRIDGE_CHUNK_BYTES` исходных байт;
 * - `SEQUENCE_TOO_LARGE` — последовательность переполнила потолок `PROTOCOL_LIMITS`;
 * - `UNEXPECTED_SEQUENCE` — сообщение не продолжает текущую последовательность.
 */

import {
  EDITOR_BRIDGE_CHUNK_BYTES,
  EDITOR_BRIDGE_MESSAGE_TYPES,
  EDITOR_BRIDGE_VERSION,
  type EditorBridgeMessageType,
} from '../../../config/editor';
import { decodeBase64, encodeBase64 } from '../codec/base64';

/** Типизированный код отказа моста (AD-38). */
export type EditorBridgeRejectionCode =
  | 'UNSUPPORTED'
  | 'MALFORMED'
  | 'MALFORMED_BASE64'
  | 'CHUNK_TOO_LARGE'
  | 'SEQUENCE_TOO_LARGE'
  | 'UNEXPECTED_SEQUENCE';

/** Разобранное сообщение моста: ровно три поля и декодированные байты. */
export interface EditorBridgeEnvelope {
  readonly v: number;
  readonly type: EditorBridgeMessageType;
  readonly b64: string;
}

/** Результат разбора: сообщение либо типизированный отказ. */
export type EditorBridgeParseResult =
  | { readonly ok: true; readonly envelope: EditorBridgeEnvelope; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly code: EditorBridgeRejectionCode };

/** Поля конверта: ни одного сверх этого списка (AC1). */
const ENVELOPE_FIELDS = ['v', 'type', 'b64'] as const;

/** Проверяет, что строка — тип из закрытого списка (AC2). */
export function isEditorBridgeMessageType(value: unknown): value is EditorBridgeMessageType {
  return (
    typeof value === 'string' &&
    (EDITOR_BRIDGE_MESSAGE_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Собирает одно сообщение конверта.
 *
 * Разбиение на чанки — забота вызывающего (`encodeBridgeSequence`): здесь
 * кодируется ровно переданный апдейт, чтобы размер чанка проверялся в одном
 * месте и по исходным байтам, а не по длине base64.
 */
export function encodeBridgeEnvelope(type: EditorBridgeMessageType, bytes: Uint8Array): string {
  return JSON.stringify({
    v: EDITOR_BRIDGE_VERSION,
    type,
    b64: encodeBase64(bytes),
  } satisfies EditorBridgeEnvelope);
}

function refuse(code: EditorBridgeRejectionCode): EditorBridgeParseResult {
  return { ok: false, code };
}

/**
 * Разбирает сообщение моста.
 *
 * Порядок проверок — часть контракта: сначала форма (строка/объект/поля), потом
 * версия и тип (`UNSUPPORTED`), потом base64 и размер. Так `v: 2` с битым base64
 * получает `UNSUPPORTED` — версия не наша, и разбирать её содержимое нельзя.
 */
export function parseBridgeMessage(raw: unknown): EditorBridgeParseResult {
  if (typeof raw !== 'string') return refuse('MALFORMED');

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return refuse('MALFORMED');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return refuse('MALFORMED');
  }

  const record = parsed as Record<string, unknown>;
  const fields = Object.keys(record);

  if (fields.length !== ENVELOPE_FIELDS.length) return refuse('MALFORMED');
  if (!ENVELOPE_FIELDS.every((field) => fields.includes(field))) return refuse('MALFORMED');

  if (record.v !== EDITOR_BRIDGE_VERSION) return refuse('UNSUPPORTED');
  if (!isEditorBridgeMessageType(record.type)) return refuse('UNSUPPORTED');
  if (typeof record.b64 !== 'string') return refuse('MALFORMED');

  let bytes: Uint8Array;

  try {
    bytes = decodeBase64(record.b64);
  } catch {
    // Кодек различает подпункты RFC, но мосту это не нужно: наружу уходит один
    // код «битый base64», и документ от него не меняется.
    return refuse('MALFORMED_BASE64');
  }

  if (bytes.length > EDITOR_BRIDGE_CHUNK_BYTES) return refuse('CHUNK_TOO_LARGE');

  return {
    ok: true,
    envelope: { v: EDITOR_BRIDGE_VERSION, type: record.type, b64: record.b64 },
    bytes,
  };
}
