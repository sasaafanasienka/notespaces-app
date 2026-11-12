/**
 * Эфемерное awareness-состояние движка (E3-S3, AC3; AD-27).
 *
 * Awareness — это «кто ещё здесь»: курсоры, присутствие, статус. Он не
 * персистится, не влияет на `connectionStatus`, не попадает в `onUpdate` и не
 * имеет никакого отношения к контенту заметки — поэтому у него **отдельный**
 * «эфирный» `Y.Doc`, а не документ контента (движок не открывает документ
 * вовсе, AD-27). Документ нужен только потому, что `new Awareness(doc)`
 * требует его в конструкторе; содержимое этого документа никогда не читается
 * и не отправляется.
 *
 * Ловушка `y-protocols/awareness 1.0.7`: конструктор запускает `setInterval`,
 * который держит процесс (и тестовый прогон) живым. Поэтому состояние
 * создаётся на каждый сокет и уничтожается при закрытии сокета, уходе в
 * background, смене `epoch` и `closeAllRealtime()` — через
 * `destroyAwareness` из `src/protocol`. Свой локальный клиент в снапшот не
 * попадает: у него нет состояния (`setLocalState(null)`), и пустая запись
 * только путала бы потребителя.
 */

import * as Y from 'yjs';

import {
  applyAwareness,
  createAwareness,
  destroyAwareness,
} from '../../../protocol/awareness';

/** Состояние одного клиента: часы и непрозрачный `state`. */
export interface AwarenessClientState {
  readonly clock: number;
  readonly state: Readonly<Record<string, unknown>>;
}

/** Снимок awareness: `clientId → { clock, state }` (AC3). */
export type AwarenessSnapshot = ReadonlyMap<number, AwarenessClientState>;

/** Эфемерное состояние, живущее ровно столько же, сколько сокет. */
export interface RealtimeAwarenessState {
  /** Применяет входящий awareness-update (лимит проверяется кодеком). */
  apply(update: Uint8Array): void;
  /** Текущий снимок; пустая карта после `destroy()`. */
  snapshot(): AwarenessSnapshot;
  /** Вызывается ровно один раз; идемпотентно. */
  destroy(): void;
  readonly destroyed: boolean;
}

/**
 * Создаёт состояние awareness для одного соединения.
 *
 * `setLocalState(null)` сразу после конструктора: локальных курсоров у движка
 * нет (UI — S6), а пустая запись собственного клиента не должна выглядеть как
 * присутствие.
 */
export function createRealtimeAwareness(): RealtimeAwarenessState {
  const doc = new Y.Doc();
  const awareness = createAwareness(doc);
  let destroyed = false;

  // Конструктор положил пустое локальное состояние; убираем его.
  awareness.setLocalState(null);

  return {
    apply(update) {
      if (destroyed) return;
      // `applyAwareness` проверяет `maxAwarenessBytes` до применения: слишком
      // большой update не попадает в состояние.
      applyAwareness(awareness, update, 'realtime');
    },

    snapshot() {
      if (destroyed) return new Map<number, AwarenessClientState>();

      const snapshot = new Map<number, AwarenessClientState>();
      for (const [clientId, state] of awareness.getStates()) {
        const meta = awareness.meta.get(clientId);
        snapshot.set(clientId, {
          clock: meta === undefined ? 0 : meta.clock,
          state: state as Readonly<Record<string, unknown>>,
        });
      }
      return snapshot;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      // Останавливает интервал `y-protocols`; без этого процесс не завершится.
      destroyAwareness(awareness);
      doc.destroy();
    },

    get destroyed() {
      return destroyed;
    },
  };
}
