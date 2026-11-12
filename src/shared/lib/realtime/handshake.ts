/**
 * Handshake и разбор входящих `SYNC` (E3-S3, AC2, AC3).
 *
 * Контракт сервера проще гайда `y-websocket`: **сервер не присылает свой
 * `sync-step-1`**. На клиентский `sync-step-1` он отвечает `sync-step-2` (то,
 * чего клиенту не хватает) и отдельным кадром `DURABLE_STATE_VECTOR`. Поэтому
 * движку не нужен ответ `sync-step-2` на серверный `step-1`: такого кадра не
 * будет. Если он всё же придёт (старая/чужая реализация), движок не падает и
 * ничего не отправляет — только оставляет типизированную диагностику.
 *
 * Сообщение внутри кадра передаётся порту `onUpdate` **как есть**: движок не
 * владеет `Y.Doc` (AD-27) и не имеет права применять апдейт. Он лишь говорит,
 * что это за сообщение (`kind`) и к какому поколению заметки оно относится.
 * Порт S4 сам разберёт `sync-v1`-сообщение кодеком S1 и персистит апдейт.
 *
 * Проверка лимита `maxEncodedUpdateBytes` (900 KiB) происходит в
 * `encodeSyncUpdate` — до сборки кадра и до `send`, поэтому слишком большой
 * локальный апдейт не попадает в сокет вовсе.
 */

import { encodeClientFrame } from '../../../protocol/frames';
import {
  SYNC_MESSAGE_TYPE,
  encodeSyncStep1FromStateVector,
  encodeSyncUpdate,
  readSyncMessageType,
} from '../../../protocol/sync';

/** Вид входящего `SYNC`, как его понимает порт `onUpdate` (AC3). */
export type RealtimeSyncKind = 'sync-step-2' | 'update';

/** Результат разбора входящего `SYNC`: либо апдейт, либо «не наш» `step-1`. */
export type IncomingSync =
  | { readonly kind: RealtimeSyncKind }
  | { readonly kind: 'sync-step-1' };

/**
 * `SYNC`-кадр с `sync-step-1` из готового state vector.
 *
 * `getStateVector` — порт контентного слоя: движок не открывает документ и не
 * вычисляет вектор сам. Один и тот же порт вызывается на каждом upgrade —
 * после разрыва state vector мог измениться (локальные правки, применённые
 * апдейты), поэтому кэшировать его нельзя.
 */
export function encodeSyncStep1Frame(getStateVector: () => Uint8Array): Uint8Array {
  const message = encodeSyncStep1FromStateVector(getStateVector());
  return encodeClientFrame({ frameType: 'SYNC', payload: message });
}

/**
 * `SYNC`-кадр с одним локальным Yjs-апдейтом (для `sendUpdate`).
 *
 * Бросает `ProtocolFrameError('MESSAGE_TOO_LARGE')` при превышении 900 KiB —
 * `sendUpdate` превращает это в `false`, не отправляя ничего в сокет.
 */
export function encodeSyncUpdateFrame(update: Uint8Array): Uint8Array {
  const message = encodeSyncUpdate(update);
  return encodeClientFrame({ frameType: 'SYNC', payload: message });
}

/**
 * Классифицирует входящее `sync-v1`-сообщение.
 *
 * Ошибки формы (пустое сообщение, неизвестный subtype, обрезанная длина,
 * лишние байты) — `ProtocolFrameError` из кодека: движок превращает их в
 * диагностику и продолжает жить.
 */
export function readIncomingSync(message: Uint8Array): IncomingSync {
  const messageType = readSyncMessageType(message);

  switch (messageType) {
    case SYNC_MESSAGE_TYPE.SYNC_STEP_2:
      return { kind: 'sync-step-2' };
    case SYNC_MESSAGE_TYPE.UPDATE:
      return { kind: 'update' };
    case SYNC_MESSAGE_TYPE.SYNC_STEP_1:
      return { kind: 'sync-step-1' };
  }
}
