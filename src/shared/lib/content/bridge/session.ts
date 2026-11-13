/**
 * Состояние моста: сборка последовательностей и разбор входящих сообщений
 * (E4-S2; AD-27, AD-33, AD-38).
 *
 * Почему отдельный чистый объект, а не код в компоненте. Протокол одинаков для
 * обеих сторон: нативный слой отдаёт полное состояние и принимает апдейты
 * зеркала, зеркало принимает состояние и отдаёт свои апдейты. Разница — только в
 * том, что каждая сторона согласна принимать (`direction`). Логика без React,
 * без `Y.Doc` и без `postMessage` проверяется тестом на фейковом канале (NFR2), а
 * React Compiler не выводит зависимости из ручного массива (NFR7).
 *
 * Чего здесь нет: записи в базу, кадров сокета и соединений. Мост отдаёт
 * апдейт порту `applyState` — единственная точка персиста и отправки живёт выше
 * (S3; AC6). Соединений мост не открывает вовсе (AD-33, AR1).
 *
 * Почему последовательности не чередуются. В конверте нет номера чанка: порядок
 * доставки и есть порядок, а конец — `end`. Поэтому открыта максимум одна
 * последовательность, а чанк другого типа или `end` без начала — типизированный
 * отказ (`UNEXPECTED_SEQUENCE`), а не «склеим как получится».
 */

import { encodeBridgeEnvelope, parseBridgeMessage, type EditorBridgeRejectionCode } from './envelope';
import {
  createBridgeSequence,
  EMPTY_SEQUENCE_BYTES,
  encodeBridgeSequence,
  type EditorBridgeSequence,
  type EditorBridgeSequenceType,
} from './chunking';

/** Куда смотрит сторона моста (AC6). */
export type EditorBridgeDirection = 'native' | 'mirror';

/** Исход разбора одного сообщения зеркала/нативного слоя. */
export type EditorBridgeReceive =
  | { readonly kind: 'ready' }
  | { readonly kind: 'accepted' }
  | { readonly kind: 'applied' }
  | { readonly kind: 'refused'; readonly code: EditorBridgeRejectionCode };

/** Порты стороны моста: чтение состояния нативно, применение — снаружи. */
export interface EditorBridgeSessionOptions {
  readonly direction: EditorBridgeDirection;
  /** `clientID` этой стороны: случаен, ≠ 1 и ≠ `clientID` другой стороны (AC3). */
  readonly clientId: number;
  /** Полное состояние документа — только у нативной стороны (`encodeDocument`). */
  readonly readState: () => Uint8Array;
  /**
   * Применяет собранную последовательность.
   *
   * Вызывается ровно один раз на закрытую `end` последовательность; исключение
   * из порта перехватывается и превращается в `MALFORMED`, чтобы мост не ронял
   * JS-поток и не менял документ наполовину (AC2).
   */
  readonly applyState: (bytes: Uint8Array, kind: EditorBridgeSequenceType) => void;
}

/** Публичный контракт стороны моста. */
export interface EditorBridgeSession {
  readonly clientId: number;
  readonly direction: EditorBridgeDirection;
  /** Полное состояние нативного документа: чанки `document` и `end`. */
  encodeDocument(): readonly string[];
  /** Инкрементальный апдейт: чанки `update` и `end`, без батчинга (AD-27). */
  encodeUpdate(update: Uint8Array): readonly string[];
  /** Одно входящее сообщение: типизированный исход, без исключений наружу. */
  receive(raw: unknown): EditorBridgeReceive;
  /** Забывает открытую последовательность (перезагрузка зеркала). */
  reset(): void;
}

function refused(code: EditorBridgeRejectionCode): EditorBridgeReceive {
  return { kind: 'refused', code };
}

/**
 * Создаёт сторону моста.
 *
 * `direction` не косметика: нативная сторона не принимает `document` (документом
 * владеет она), зеркало принимает и `document`, и `update`.
 */
export function createEditorBridgeSession(
  options: EditorBridgeSessionOptions,
): EditorBridgeSession {
  let open: EditorBridgeSequence | null = null;

  function accepts(type: EditorBridgeSequenceType): boolean {
    return options.direction === 'mirror' ? true : type === 'update';
  }

  function reset(): void {
    open = null;
  }

  function applySequence(sequence: EditorBridgeSequence): EditorBridgeReceive {
    const kind = sequence.type;
    const bytes = sequence.take();

    try {
      options.applyState(bytes, kind);
    } catch {
      // Разбор апдейта уже произошёл; исключение порта — либо уничтоженный
      // документ, либо испорченные байты. Наружу — код, не стек (AD-38).
      return refused('MALFORMED');
    }

    return { kind: 'applied' };
  }

  return {
    clientId: options.clientId,
    direction: options.direction,

    encodeDocument(): readonly string[] {
      try {
        return encodeBridgeSequence('document', options.readState());
      } catch {
        // Документ уже уничтожен (сессия закрылась между запросом и ответом):
        // пустое состояние честнее исключения в обработчике события WebView.
        return [encodeBridgeEnvelope('end', EMPTY_SEQUENCE_BYTES)];
      }
    },

    encodeUpdate(update: Uint8Array): readonly string[] {
      return encodeBridgeSequence('update', update);
    },

    receive(raw: unknown): EditorBridgeReceive {
      const parsed = parseBridgeMessage(raw);

      if (!parsed.ok) return refused(parsed.code);

      if (parsed.envelope.type === 'ready') {
        // Просьба о состоянии: всё, что было начато до неё, уже неактуально.
        reset();

        return options.direction === 'native' ? { kind: 'ready' } : refused('UNEXPECTED_SEQUENCE');
      }

      if (parsed.envelope.type === 'end') {
        if (open === null) return refused('UNEXPECTED_SEQUENCE');

        const sequence = open;
        open = null;

        return applySequence(sequence);
      }

      if (!accepts(parsed.envelope.type)) {
        reset();

        return refused('UNEXPECTED_SEQUENCE');
      }

      if (open === null) open = createBridgeSequence(parsed.envelope.type);
      if (open.type !== parsed.envelope.type) {
        reset();

        return refused('UNEXPECTED_SEQUENCE');
      }

      if (!open.push(parsed.bytes)) {
        // Последовательность переполнила потолок `PROTOCOL_LIMITS`: второй
        // константы нет, а частично применять документ нельзя.
        reset();

        return refused('SEQUENCE_TOO_LARGE');
      }

      return { kind: 'accepted' };
    },

    reset,
  };
}
