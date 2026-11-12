/**
 * Бюджет одной сессии prefetch — 12 MiB по умолчанию (E2-S5, AC3; AD-54).
 *
 * Что это и чем это не является. Бюджет сессии ограничивает, сколько контента
 * разрешено скачать за проход окна; бюджет устройства (`CONTENT_BUDGET_BYTES`,
 * 64 MiB) ограничивает, сколько разрешено хранить, и живёт в E2-S6. Два числа
 * похожи, поэтому у них разные модули и разные счётчики (риск 7 эпика).
 *
 * Что считается. Байты `update` (тело ответа после декодирования base64), а не
 * длина base64-строки: base64 раздувает объём на треть, и учёт по нему
 * остановил бы prefetch заметно раньше лимита.
 *
 * Когда счётчик обнуляется:
 * - **на старте процесса** — он живёт в памяти и нигде не персистится, поэтому
 *   новый процесс начинает с нуля;
 * - **при возврате в `AUTHENTICATED` после `DEGRADED`** — это делает вызывающий
 *   слой (`entities/note`), потому что состояние сессии известно ему, а движку
 *   контента — нет (AD-50).
 *
 * Почему остановка происходит «до старта», а не «до ответа». Запрос, который уже
 * ушёл, нельзя отменить по бюджету, не потеряв уже потраченный токен и байты.
 * Поэтому проверка стоит перед стартом: последний запрос, уложившийся в бюджет,
 * выполняется, следующий — нет (AC3).
 */

import { CONTENT_SESSION_BUDGET_BYTES } from '../../../config';

/** Снимок бюджета: счётчики для очереди и диагностики (AC3, AC8). */
export interface SessionBudgetSnapshot {
  /** Скачано за сессию, байт `update`. */
  readonly spentBytes: number;
  /** Предел сессии, байт. */
  readonly budgetBytes: number;
  /** Сколько ещё можно скачать; `0` — бюджет исчерпан. */
  readonly remainingBytes: number;
  /** Сколько запросов учтено (в том числе `304`, у которых тело пустое). */
  readonly requests: number;
  /** Бюджет исчерпан: новые запросы не начинаются (AC3). */
  readonly exhausted: boolean;
}

/** Зависимости бюджета. */
export interface SessionBudgetOptions {
  /** Предел; по умолчанию `CONTENT_SESSION_BUDGET_BYTES` (12 MiB, AD-54). */
  readonly budgetBytes?: number;
  /** Уведомление об изменении счётчиков (диагностика, тесты). */
  readonly onChange?: (snapshot: SessionBudgetSnapshot) => void;
}

/** Счётчик сессии: проверка перед стартом и учёт после ответа (AC3). */
export interface SessionBudget {
  /** Можно ли начинать следующий запрос. */
  canStart(): boolean;
  /** Учитывает скачанное; `0` — для `304` (тело не читалось). */
  record(bytes: number): void;
  /** Обнуляет счётчик: новый процесс или возврат `DEGRADED → AUTHENTICATED`. */
  reset(): void;
  getSnapshot(): SessionBudgetSnapshot;
}

/** Создаёт счётчик бюджета сессии (AC3). */
export function createSessionBudget(options: SessionBudgetOptions = {}): SessionBudget {
  const budgetBytes = options.budgetBytes ?? CONTENT_SESSION_BUDGET_BYTES;

  let spentBytes = 0;
  let requests = 0;

  function snapshot(): SessionBudgetSnapshot {
    const remainingBytes = Math.max(0, budgetBytes - spentBytes);

    return {
      spentBytes,
      budgetBytes,
      remainingBytes,
      requests,
      exhausted: spentBytes >= budgetBytes,
    };
  }

  function notify(): void {
    options.onChange?.(snapshot());
  }

  return {
    canStart(): boolean {
      return spentBytes < budgetBytes;
    },

    record(bytes: number): void {
      requests += 1;

      // Мусорные значения не должны ни обнулять счётчик, ни уводить его в
      // бесконечность: учитывается только конечная неотрицательная длина.
      if (Number.isFinite(bytes) && bytes > 0) {
        spentBytes += bytes;
      }

      notify();
    },

    reset(): void {
      spentBytes = 0;
      requests = 0;
      notify();
    },

    getSnapshot: snapshot,
  };
}

let sharedBudget: SessionBudget | null = null;

/**
 * Бюджет сессии процесса — один на приложение (AC3).
 *
 * Почему синглтон, а не «свой на экран». Бюджет называется **сессией** и
 * обнуляется на старте процесса и при возврате `DEGRADED → AUTHENTICATED`; если
 * бы каждый монтаж экрана создавал свой счётчик, уход с экрана и возврат
 * сбрасывали бы израсходованное, и лимит 12 MiB обходился бы прокруткой туда и
 * обратно. Поэтому счётчик общий, а сбрасывают его только две названные точки.
 */
export function getSessionBudget(options: SessionBudgetOptions = {}): SessionBudget {
  sharedBudget ??= createSessionBudget(options);

  return sharedBudget;
}

/**
 * Подменяет общий бюджет (тесты, полный wipe).
 *
 * `null` — забыть счётчик: следующий вызов `getSessionBudget` создаст новый.
 */
export function setSessionBudget(budget: SessionBudget | null): void {
  sharedBudget = budget;
}
