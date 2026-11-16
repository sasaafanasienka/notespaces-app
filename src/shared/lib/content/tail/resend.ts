/**
 * Переотправка неподтверждённого хвоста открытой заметки (E9-S5; AD-5, AD-30,
 * AD-34, AD-35, AD-36, AD-55).
 *
 * Зачем модуль. «Durable» не значит «доехало»: правка, сделанная без сети, лежит
 * в `yjs_updates` строкой `acked = 0` и сама не отправляется — движок на upgrade
 * шлёт только `sync-step-1` (`realtime/engine.ts:583–609`), а `sendUpdate`
 * (`:249`) зовётся лишь из живой правки. Для пользователя это выглядело бы как
 * «сохранилось и никуда не поехало». Здесь закрыт ровно этот шов, и только он.
 *
 * Чего здесь нет и почему:
 * - **никакой записи.** `acked` ставит только компакция по
 *   `DURABLE_STATE_VECTOR` (AD-34 + Q1), а отправка — не доказательство (AD-5).
 *   Поэтому функция только читает существующие строки и отдаёт их байты в `send`;
 *   у неё нет ни транзакций, ни новых строк, ни флагов;
 * - **никакого таймера, цикла и повторов.** Один вызов — один проход по уже
 *   лежащим строкам. Вызывающий (`entities/note`) делает его на существующем
 *   событии «соединение установлено», поэтому второго триггера и второго
 *   владельца хвоста не появляется (AD-30);
 * - **никакой политики поколений.** Строки пары читаются существующим
 *   `readTail`, то есть уже скоупятся `(note_id, generation)`; карантинные
 *   строки (`quarantined = 1`) не отправляются вовсе — это материал решения
 *   пользователя, а не «почти отправленное» (AD-35).
 *
 * Почему отказ чтения — типизированный исход, а не исключение. Функция живёт на
 * пути обработчика статуса соединения, где бросать нельзя (иначе отказ базы стал
 * бы unhandled rejection), а «молча ничего не отправили» — ложь: вызывающий
 * обязан увидеть, что проход не состоялся, и оставить состояние «не передано».
 * Поэтому наружу уходит `{ok: false, code: 'TAIL_READ_FAILED'}` без текста
 * драйвера: в нём может оказаться SQL, а контент и диагностика БД не логируются
 * (AD-39).
 *
 * Почему порядок `seq` сортируется ещё раз, хотя SQL уже сортирует. Порядок
 * отправки — часть контракта (Yjs-апдейты одной пары обязаны уходить в порядке
 * применения), и он не должен зависеть от того, что вернул драйвер: `readTail`
 * обещает порядок сегодня, а явная сортировка делает обещание модуля
 * самодостаточным и проверяемым на поддельном драйвере.
 */

import { openAppDatabase, type Db } from '../../storage';
import { readTail } from './tailRepository';
import type { TailUpdate } from './types';

/** Что переотправить: пара `(noteId, generation)` и точка отправки (AC1). */
export interface ResendPendingTailInput {
  /** Заметка, чей хвост читается (`yjs_updates.note_id`). */
  readonly noteId: string;
  /** Поколение открытого документа; строки другого поколения не читаются (AD-35). */
  readonly generation: number;
  /**
   * Отправка байтов строки; в приложении — `RealtimeHandle.sendUpdate`.
   *
   * `false` — кадр не ушёл (сокет закрыт, чужой `epoch`, отозванный доступ):
   * проход останавливается, а оставшиеся строки ждут следующего соединения.
   * Ничего не подтверждается: `true` здесь значит «сокет принял байты», а не
   * «сервер применил и подтвердил» (AD-5).
   */
  readonly send: (update: Uint8Array) => boolean;
}

/** Зависимости: всё, что тесту нужно подменить. */
export interface ResendPendingTailOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

/**
 * Итог прохода (AC1, AC2).
 *
 * `sent` — сколько строк сокет принял, `remaining` — сколько осталось
 * (`0` — всё передано; строки при этом остаются `acked = 0` до компакции).
 * `ok: false` — хвост прочитать не удалось: отправлять было нечего и не по чему,
 * и вызывающий не имеет права считать проход состоявшимся.
 */
export type ResendPendingTailOutcome =
  | {
      readonly ok: true;
      /** Сколько апдейтов сокет принял в этом проходе. */
      readonly sent: number;
      /** Сколько строк осталось непереданными (включая ту, на которой встали). */
      readonly remaining: number;
    }
  | {
      readonly ok: false;
      /** Единственная причина: чтение хвоста не удалось. */
      readonly code: 'TAIL_READ_FAILED';
    };

/** Строки, которые подлежат переотправке: не подтверждённые и не карантинные. */
function isSendable(row: TailUpdate): boolean {
  return !row.acked && !row.quarantined;
}

/**
 * Переотправляет неподтверждённый хвост пары в порядке `seq` (AC1, AC2).
 *
 * Ничего не пишет, `acked` не ставит и ошибок не глотает: исход — типизированный
 * (`ResendPendingTailOutcome`). Повторный вызов на тех же байтах безопасен:
 * Yjs-апдейт идемпотентен, поэтому повторный `connected` повторяет отправку, а
 * сервер применяет каждый апдейт один раз.
 */
export async function resendPendingTail(
  input: ResendPendingTailInput,
  options: ResendPendingTailOptions = {},
): Promise<ResendPendingTailOutcome> {
  const openDatabase = options.openDatabase ?? openAppDatabase;

  let rows: readonly TailUpdate[];

  try {
    const db = await openDatabase();
    rows = await readTail(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
    });
  } catch {
    // Причина не пробрасывается и не логируется: в тексте ошибки драйвера может
    // оказаться SQL. Вызывающему важен факт «прохода не было», а не строка.
    return { ok: false, code: 'TAIL_READ_FAILED' };
  }

  const pending = rows.filter(isSendable).sort((left, right) => left.seq - right.seq);
  let sent = 0;

  for (const row of pending) {
    if (!input.send(row.update)) {
      return { ok: true, sent, remaining: pending.length - sent };
    }

    sent += 1;
  }

  return { ok: true, sent, remaining: 0 };
}
