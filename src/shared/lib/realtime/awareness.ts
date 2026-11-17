/**
 * Эфемерное awareness-состояние движка (E3-S3, AC3; E10-S2, AC1–AC5; AD-27).
 *
 * Awareness — это «вижу другого клиента», а не присутствие в UI: курсоров,
 * аватаров и списка «кто здесь» здесь нет и не будет (спина `:515`: R7 — про
 * сходимость, не про присутствие). Поэтому состояние — **маркер**: пустой
 * объект `{}`, у которого есть ровно один смысл («я здесь») и нет ни одного поля
 * с контентом — ни `noteId`, ни `userId`, ни текста пункта, ни заголовка, ни
 * токена (AD-39, контракт 1.1.0 `AWARENESS`).
 *
 * Собственное присутствие публикуется, но в снимок не попадает: продукту нужны
 * **чужие** клиенты, иначе «сессия никого не видит» стало бы недостижимым
 * утверждением. Ловушка `y-protocols/awareness 1.0.7` в том, что конструктор
 * сразу ставит локальное состояние `{}` (и запускает `setInterval`), поэтому
 * `getStates()` всегда содержит собственную запись — исключение её по
 * `clientID` это явное правило, а не следствие.
 *
 * Интервал `y-protocols` держит процесс (и тестовый прогон) живым, поэтому
 * состояние создаётся на каждый сокет и уничтожается при закрытии сокета, уходе
 * в background, смене `epoch` и `closeAllRealtime()` — через `destroyAwareness`
 * из `src/protocol`. `destroy()` уведомляет наблюдателей **после** того, как
 * помечен уничтоженным: снимок уже пуст, и продукт снимает число клиентов.
 */

import type { Awareness } from 'y-protocols/awareness';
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

/**
 * Наблюдатель изменения снимка (E10-S2, AC1, AC4).
 *
 * Вызывается после применённого входящего update, после изменения собственного
 * присутствия и после `destroy()`. Аргумент говорит, **что** изменилось: число
 * чужих клиентов и признак «изменилось наше собственное присутствие» — по нему
 * движок отправляет кадр продления.
 */
export type AwarenessListener = (change: AwarenessChange) => void;

/** Что именно изменилось; второй копии состояния не бывает. */
export interface AwarenessChange {
  /**
   * Изменилось собственное присутствие (`setLocalState`).
   *
   * `y-protocols` сам поднимает clock локального состояния примерно каждые 15 с
   * и уведомляет об этом событием `update` с origin `'local'`. Пока эти update
   * не уходят в сокет, второй клиент снимает нас по `outdatedTimeout` (30 с) —
   * то есть сигнал «вижу другого клиента» гас бы на живом соединении.
   */
  readonly local: boolean;
  /** Число чужих клиентов после изменения. */
  readonly peerCount: number;
}

/** Эфемерное состояние, живущее ровно столько же, сколько сокет. */
export interface RealtimeAwarenessState {
  /** Применяет входящий awareness-update (лимит проверяется кодеком). */
  apply(update: Uint8Array): void;
  /** Текущий снимок **чужих** клиентов; пустая карта после `destroy()`. */
  snapshot(): AwarenessSnapshot;
  /** Число чужих клиентов; `0` — единственный признак «в заметке один клиент». */
  peerCount(): number;
  /**
   * Подписка на изменение снимка; отписка идемпотентна.
   *
   * Уведомляет и о продлении собственного присутствия (`change.local`): движок
   * обязан отправить это изменение в сокет, иначе присутствие истечёт по
   * `outdatedTimeout`.
   */
  subscribe(listener: AwarenessListener): () => void;
  /**
   * Продлевает собственное присутствие: поднимает clock маркера и уведомляет
   * наблюдателей (`change.local`), чтобы движок отправил кадр.
   *
   * Нужно потому, что `applyAwarenessUpdate` принимает состояние только при
   * `currClock < clock`: повторная отправка того же clock не обновляет
   * `lastUpdated` у получателя и **не** спасает от `outdatedTimeout` (30 с).
   * Продление обязано менять clock — здесь его меняет `setLocalState`.
   */
  renew(): void;
  /** Вызывается ровно один раз; идемпотентно. */
  destroy(): void;
  readonly destroyed: boolean;
  /**
   * Сырое состояние `y-protocols`.
   *
   * Существует ровно для одного потребителя — движка, который кодирует
   * присутствие в **единственной** точке публикации. Второго способа прочитать
   * или изменить состояние снаружи нет.
   */
  readonly native: Awareness;
}

/**
 * Создаёт состояние awareness для одного соединения.
 *
 * Локальное состояние, поставленное конструктором `Awareness`, — это и есть
 * публикуемое присутствие: `setLocalState(null)` здесь стоять не должен, иначе
 * клиент невидим второму участнику, и сигнал guard'а перестановки вырожден.
 */
export function createRealtimeAwareness(): RealtimeAwarenessState {
  const doc = new Y.Doc();
  const awareness = createAwareness(doc);
  const ownClientId = awareness.clientID;
  const listeners = new Set<AwarenessListener>();
  let destroyed = false;

  // Присутствие-маркер. Первый `setLocalState` конструктора даёт clock **0**, а
  // `applyAwarenessUpdate` принимает update только при `currClock < clock`, то
  // есть clock 0 не принимает никто — ни сервер, ни второй клиент. Поэтому
  // маркер ставится вторым вызовом (clock 1): иначе «клиент публикует
  // присутствие» было бы правдой только про наш собственный процесс.
  const presence: Readonly<Record<string, never>> = {};
  awareness.setLocalState(presence);

  function snapshot(): AwarenessSnapshot {
    const result = new Map<number, AwarenessClientState>();
    if (destroyed) return result;

    for (const [clientId, state] of awareness.getStates()) {
      // Собственный клиент — не «другой клиент» (AC4). Без этой строки пустая
      // карта недостижима: конструктор уже положил `{}` в `getStates()`.
      if (clientId === ownClientId) continue;

      const meta = awareness.meta.get(clientId);
      result.set(clientId, {
        clock: meta === undefined ? 0 : meta.clock,
        state: state as Readonly<Record<string, unknown>>,
      });
    }
    return result;
  }

  /**
   * Единственный источник событий снимка: собственные события `y-protocols`.
   *
   * Слушать `update`, а не звать наблюдателей вручную из `apply`, нужно ровно
   * из-за продления: библиотека сама поднимает clock локального состояния
   * каждые ~15 с (`awareness.js:59–77`), и это единственный признак, по которому
   * движок узнаёт, что кадр присутствия пора отправить заново.
   */
  function onNativeUpdate(
    _changes: { readonly added: number[]; readonly updated: number[]; readonly removed: number[] },
    origin: unknown,
  ): void {
    if (destroyed) return;

    // `setLocalState` (включая продление и снятие) помечает события как 'local';
    // входящий update приходит с нашим origin `'realtime'`.
    const change: AwarenessChange = {
      local: origin === 'local',
      peerCount: snapshot().size,
    };

    for (const listener of Array.from(listeners)) listener(change);
  }

  awareness.on('update', onNativeUpdate);

  return {
    native: awareness,

    apply(update) {
      if (destroyed) return;
      // `applyAwareness` проверяет `maxAwarenessBytes` до применения: слишком
      // большой update не попадает в состояние (AC3). Наблюдатели узнают об
      // изменении из события `update` самого awareness.
      applyAwareness(awareness, update, 'realtime');
    },

    snapshot,

    peerCount() {
      return snapshot().size;
    },

    subscribe(listener) {
      if (destroyed) return () => undefined;
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    renew() {
      if (destroyed) return;
      // `setLocalState` поднимает clock и emits 'update' с origin `'local'`;
      // наблюдатели получат `{ local: true }`, и движок отправит кадр.
      awareness.setLocalState(awareness.getLocalState() ?? presence);
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      // Снимаем обработчик до уничтожения: `setLocalState(null)` внутри
      // `destroyAwareness` иначе выглядел бы как продление и отправил бы кадр
      // присутствия в умирающий сокет.
      awareness.off('update', onNativeUpdate);
      // Останавливает интервал `y-protocols`; без этого процесс не завершится.
      destroyAwareness(awareness);
      doc.destroy();
      // Снимок уже пуст: наблюдатели видят ноль и снимают число клиентов.
      // `local: false` — повода отправлять кадр присутствия больше нет.
      for (const listener of Array.from(listeners)) {
        listener({ local: false, peerCount: 0 });
      }
      listeners.clear();
    },

    get destroyed() {
      return destroyed;
    },
  };
}
