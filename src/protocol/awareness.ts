/**
 * `AWARENESS` (frameType 1) поверх `y-protocols/awareness` 1.0.7 (AD-42).
 *
 * Awareness эфемерен: не персистится, может теряться, не содержит контента
 * документа. Кодек только кодирует/применяет update и проверяет лимит
 * `maxAwarenessBytes`.
 *
 * Важная ловушка `y-protocols/awareness 1.0.7`: конструктор `Awareness`
 * запускает `setInterval`, и без `destroy()` процесс (и тест) не завершается.
 * Поэтому здесь есть `createAwareness`/`destroyAwareness`: движок обязан
 * вызывать `destroyAwareness` при закрытии сокета, уходе в background, смене
 * `epoch` и размонтировании, а тесты — в `afterEach`.
 */

import type * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from 'y-protocols/awareness';

import { assertWithinLimit } from './limits';

/**
 * Создаёт awareness для документа.
 *
 * Возвращённый объект держит интервал, поэтому его нужно уничтожать.
 */
export function createAwareness(doc: Y.Doc): Awareness {
  return new Awareness(doc);
}

/** Останавливает интервал awareness. Идемпотентно по контракту библиотеки. */
export function destroyAwareness(awareness: Awareness): void {
  awareness.destroy();
}

/**
 * Кодирует один awareness-update для перечисленных клиентов.
 *
 * Лимит проверяется после того, как библиотека собрала update, но до сборки
 * кадра и до отправки: превышение не попадает в сокет. Это единственное место,
 * где байты уже существуют — их создаёт `y-protocols`, а не наш код.
 */
export function encodeAwareness(
  awareness: Awareness,
  clients: number[] = [awareness.clientID],
): Uint8Array {
  const update = encodeAwarenessUpdate(awareness, clients);
  assertWithinLimit('maxAwarenessBytes', update.length);
  return update;
}

/**
 * Применяет awareness-update, но сначала проверяет лимит: слишком большой
 * входящий update отвергается до того, как попадёт в состояние awareness.
 */
export function applyAwareness(
  awareness: Awareness,
  update: Uint8Array,
  origin: unknown,
): void {
  assertWithinLimit('maxAwarenessBytes', update.length);
  applyAwarenessUpdate(awareness, update, origin);
}
