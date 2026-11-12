/**
 * Loopback-транспорт между двумя независимыми клиентами (E3-S7, AC2; AD-44).
 *
 * Зачем свой транспорт, а не сеть/`FakeWebSocket`. AC2 требует сходимости двух
 * клиентов на **настоящих** кадрах кодека после duplicate/reorder/delay, но в
 * тестах нет ни сети, ни реальных таймеров (инвариант 5 эпика). Здесь кадры
 * кодируются кодеком S1, складываются в очередь и доставляются по
 * детерминированному расписанию: одна и та же последовательность входных правок
 * и одного и того же расписания всегда даёт один и тот же порядок доставки —
 * поэтому тест не зависит от скорости машины и не «висит».
 *
 * Расписание — три операции, каждая включается своим шагом:
 * - `duplicateEvery: n` — каждый n-й кадр доставляется дважды (проверка
 *   идемпотентности применения Yjs-апдейта);
 * - `reorderEvery: n` — каждый n-й кадр меняется местами со следующим
 *   (проверка независимости от порядка: CRDT, а не «последний победил»);
 * - `delayEvery: n` + `delayDepth: d` — каждый n-й кадр придерживается: в
 *   буфере задержки одновременно живёт не больше `d` кадров, самый старый
 *   отпускается, когда буфер переполняется, а в конце доставляется остаток
 *   (проверка «поздний кадр не ломает сходимость»).
 *
 * Ни одна операция не меняет байты кадра: доставляется ровно то, что отправил
 * кодек, иначе проверялся бы не контракт, а его пересказ.
 */

/** Сторона, отправившая кадр. */
export type LoopbackPeer = 'a' | 'b';

/** Кадр в очереди: отправитель и байты, которые он произвёл. */
export interface LoopbackFrame {
  readonly from: LoopbackPeer;
  readonly bytes: Uint8Array;
}

/** Детерминированное расписание доставки. */
export interface LoopbackSchedule {
  /** Каждый n-й кадр доставляется дважды; `0`/`undefined` — без дублей. */
  readonly duplicateEvery?: number;
  /** Каждый n-й кадр меняется местами со следующим; `0`/`undefined` — порядок. */
  readonly reorderEvery?: number;
  /** Каждый n-й кадр придерживается; `0`/`undefined` — без задержек. */
  readonly delayEvery?: number;
  /** Сколько следующих кадров ждёт придержанный кадр; по умолчанию 1. */
  readonly delayDepth?: number;
}

/** Что произошло при доставке: числа для `[S3.2]` и проверок сценария. */
export interface LoopbackStats {
  /** Сколько кадров отправили клиенты (без дублей). */
  readonly framesSent: number;
  /** Сколько кадров доставлено всего (с дублями). */
  readonly delivered: number;
  /** Сколько кадров доставлено дважды. */
  readonly duplicates: number;
  /** Сколько пар кадров переставлено. */
  readonly reorders: number;
  /** Сколько кадров придержано. */
  readonly delays: number;
}

interface LoopbackPlan {
  readonly order: readonly LoopbackFrame[];
  readonly duplicates: number;
  readonly reorders: number;
  readonly delays: number;
}

/**
 * Строит порядок доставки по расписанию.
 *
 * Порядок операций фиксирован: сначала перестановки (они меняют соседство),
 * затем — по уже переставленному списку — дубли и задержки. Иначе расписание
 * «каждый второй кадр» означало бы разные кадры в зависимости от того, какая
 * операция применилась первой.
 */
function planDeliveries(
  frames: readonly LoopbackFrame[],
  schedule: LoopbackSchedule,
): LoopbackPlan {
  const reorderEvery = schedule.reorderEvery ?? 0;
  const duplicateEvery = schedule.duplicateEvery ?? 0;
  const delayEvery = schedule.delayEvery ?? 0;
  const delayDepth = Math.max(1, schedule.delayDepth ?? 1);

  const ordered = [...frames];
  let reorders = 0;

  if (reorderEvery > 0) {
    for (let index = 0; index + 1 < ordered.length; index += 1) {
      if ((index + 1) % reorderEvery !== 0) continue;
      const left = ordered[index] as LoopbackFrame;
      const right = ordered[index + 1] as LoopbackFrame;
      ordered[index] = right;
      ordered[index + 1] = left;
      reorders += 1;
      index += 1;
    }
  }

  const order: LoopbackFrame[] = [];
  const delayed: LoopbackFrame[] = [];
  let duplicates = 0;
  let delays = 0;

  ordered.forEach((frame, index) => {
    const position = index + 1;
    const copies = duplicateEvery > 0 && position % duplicateEvery === 0 ? 2 : 1;
    if (copies === 2) duplicates += 1;

    const hold = delayEvery > 0 && position % delayEvery === 0;
    if (hold) delays += 1;

    for (let copy = 0; copy < copies; copy += 1) {
      if (hold) {
        delayed.push(frame);
        continue;
      }

      order.push(frame);

      // Придержанный кадр «догоняет» поток после `delayDepth` следующих
      // кадров — задержка моделируется порядком, а не временем.
      while (delayed.length > delayDepth) {
        const released = delayed.shift();
        if (released !== undefined) order.push(released);
      }
    }
  });

  order.push(...delayed);

  return { order, duplicates, reorders, delays };
}

/**
 * Очередь кадров двух клиентов с детерминированной доставкой.
 *
 * Транспорт ничего не знает про `Y.Doc` и кодек: он принимает готовые байты и
 * отдаёт их получателю. Благодаря этому сходимость проверяется на том же кадре,
 * который ушёл бы в сокет, а не на «похожем» объекте.
 */
export class LoopbackTransport {
  private readonly frames: LoopbackFrame[] = [];

  /** Кладёт кадр в очередь; `bytes` копируются, как их копировал бы сокет. */
  send(from: LoopbackPeer, bytes: Uint8Array): void {
    this.frames.push({ from, bytes: bytes.slice() });
  }

  /** Сколько кадров ещё не доставлено. */
  get pending(): number {
    return this.frames.length;
  }

  /**
   * Доставляет все кадры по расписанию и возвращает числа сценария.
   *
   * `receive` вызывается ровно один раз на доставку (дубль — две доставки):
   * транспорт не решает, что делать с кадром, — это работа клиента и кодека.
   */
  deliverAll(
    receive: (frame: LoopbackFrame) => void,
    schedule: LoopbackSchedule = {},
  ): LoopbackStats {
    const plan = planDeliveries(this.frames, schedule);

    for (const frame of plan.order) receive(frame);

    const stats: LoopbackStats = {
      framesSent: this.frames.length,
      delivered: plan.order.length,
      duplicates: plan.duplicates,
      reorders: plan.reorders,
      delays: plan.delays,
    };

    this.frames.length = 0;

    return stats;
  }
}
