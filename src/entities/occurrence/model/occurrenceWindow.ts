/**
 * Окно occurrence: `GET /notes/{noteId}/occurrences?from&to` как транспорт
 * (E7-S6, AC2, AC3; AD-24, AD-30, AD-36, AD-51, AD-54).
 *
 * Окно — не владелец данных. Оно делает ровно три вещи: один запрос за видимый
 * диапазон, передача `items` в **общую** транзакционную функцию движка
 * (`applyOccurrenceUpsertsInTransaction` — тот же путь записи, что у страницы
 * pull, включая guard по `version` и `Unsupported` на неизвестный enum) и
 * состояние запроса для экрана. Экран после успеха перечитывает SQLite: ответ
 * никуда не отдаётся и нигде не кешируется (AD-51), потому что второй источник
 * серверных дат рядом с проекцией запрещён (AD-24).
 *
 * Чего здесь нет:
 * - **своего массива изменений.** Синтезировать `changeId`, чтобы «пропустить
 *   окно через страницу», значило бы подделать страницу. Окно передаёт
 *   `Occurrence[]` как есть; идемпотентность держится монотонностью `version`;
 * - **второго `push`/`pull`.** Окно не шаг сессии и порядок AD-30 не трогает:
 *   это отдельное чтение, курсор оно не двигает;
 * - **записи в обход fence.** Отозванный workspace не получает строк: проверка
 *   стоит в транзакционной функции движка, а не здесь (у сущности нет доступа к
 *   набору отозванных workspace, да и не должно быть).
 *
 * Поколение сессии проверяется до применения: `signOut()` (или вход другим
 * аккаунтом), случившийся пока ответ ехал, отменяет ответ целиком — он не
 * применяется и не меняет состояние окна. Это тот же гейт, что у pull
 * (`pull.ts:227–240`) и у тикета (`client.ts`, `createRealtimeTicket`).
 */

import { ApiError } from '@/shared/api';
import type { SqlDriver } from '@/shared/lib/storage';
import {
  applyOccurrenceUpsertsInTransaction,
  ChangesError,
  type OccurrenceWindowApplyInput,
  type OccurrenceWindowApplyResult,
} from '@/shared/lib/sync';

import type { OccurrenceRange } from './occurrenceRange';

/** Фазы окна: ровно те четыре, что называет AC2. */
export const OCCURRENCE_WINDOW_PHASES = ['idle', 'loading', 'ready', 'error'] as const;

/** Фаза окна. */
export type OccurrenceWindowPhase = (typeof OCCURRENCE_WINDOW_PHASES)[number];

/**
 * Почему окно не обновилось.
 *
 * `not-found` — `404 NOT_FOUND`: дат больше нет, и это не офлайн; `offline` —
 * сеть/`429`/`503` после политики повторов; `forbidden` — `401`/`403`;
 * `unsupported` — ответ пришёл, но значение вне контракта (движок сказал
 * `Unsupported`); `invalid-page` — тело не соответствует `{ items }`;
 * `unknown` — всё остальное, включая `5xx`, который не ретраится.
 */
export const OCCURRENCE_WINDOW_FAILURES = [
  'not-found',
  'offline',
  'forbidden',
  'unsupported',
  'invalid-page',
  'unknown',
] as const;

/** Причина отказа окна. */
export type OccurrenceWindowFailure = (typeof OCCURRENCE_WINDOW_FAILURES)[number];

/** Состояние окна для экрана: фаза и причина, если она есть. */
export interface OccurrenceWindowState {
  readonly phase: OccurrenceWindowPhase;
  readonly failure: OccurrenceWindowFailure | null;
}

/** Начальное состояние: окно ещё не обновлялось. */
export const IDLE_OCCURRENCE_WINDOW: OccurrenceWindowState = {
  phase: 'idle',
  failure: null,
};

/**
 * Итог одного обновления окна.
 *
 * Отдаются только счётчики и коды (AD-39): ни одной даты, ни одного `id` и ни
 * одного `checklistState` здесь нет.
 */
export interface OccurrenceWindowOutcome {
  /**
   * `applied` — запись состоялась (в том числе частичная по guard'у версии);
   * `discarded` — ответ отброшен (сменилось поколение сессии или запрос
   * отменён); `failed` — запрос/разбор/запись отказали.
   */
  readonly kind: 'applied' | 'discarded' | 'failed';
  /** Сколько элементов пришло в ответе. */
  readonly received: number;
  /** Сколько строк записано. */
  readonly applied: number;
  /** Сколько элементов проиграли guard'у по `version`. */
  readonly ignored: number;
  /** Сколько элементов не применено из-за отозванного доступа. */
  readonly fenced: number;
  /** Причина отказа; `null` — отказа нет. */
  readonly failure: OccurrenceWindowFailure | null;
}

/** Порты окна: три подменяемые точки, ровно по одной обязанности. */
export interface OccurrenceWindowPorts {
  /** Один `GET` за диапазон; валидацию формы тела делает клиент. */
  readonly fetch: (input: {
    readonly noteId: string;
    readonly range: OccurrenceRange;
    readonly signal?: AbortSignal;
  }) => Promise<readonly unknown[]>;
  /** Общая транзакционная запись движка (одна и та же со страницей pull). */
  readonly apply: (
    input: OccurrenceWindowApplyInput,
  ) => Promise<OccurrenceWindowApplyResult>;
  /** Поколение сессии: смена отменяет ответ (AD-36). */
  readonly getEpoch: () => number;
}

/** Контроллер окна: состояние, подписка и одно обновление. */
export interface OccurrenceWindowController {
  getState(): OccurrenceWindowState;
  subscribe(listener: () => void): () => void;
  /** Обновляет окно за диапазон; сеть — единственное место, где она есть. */
  load(noteId: string, range: OccurrenceRange): Promise<OccurrenceWindowOutcome>;
  dispose(): void;
}

/** Причина отказа по ошибке клиента/движка; контент в причину не попадает. */
export function occurrenceWindowFailure(error: unknown): OccurrenceWindowFailure {
  if (error instanceof ChangesError) {
    return 'unsupported';
  }

  if (error instanceof ApiError) {
    if (error.kind === 'invalid-response') return 'invalid-page';
    if (error.kind === 'network') return 'offline';
    if (error.status === 404) return 'not-found';
    if (error.status === 401 || error.status === 403) return 'forbidden';

    return 'unknown';
  }

  return 'unknown';
}

/** Итог «ничего не применено»: один конструктор, без повторов по веткам. */
function emptyOutcome(
  kind: OccurrenceWindowOutcome['kind'],
  received: number,
  failure: OccurrenceWindowFailure | null,
): OccurrenceWindowOutcome {
  return { kind, received, applied: 0, ignored: 0, fenced: 0, failure };
}

/**
 * Создаёт контроллер окна.
 *
 * Контроллер не знает ни `noteId`, ни базы: он получает запрос, запись и
 * поколение портами, поэтому тест проверяет все ветки без сети, без SQLite и без
 * рендера.
 *
 * Состояние хранится только как фаза и причина — данных окна в нём нет и быть не
 * может: между запросом и экраном стоит SQLite (AD-51).
 */
export function createOccurrenceWindow(
  ports: OccurrenceWindowPorts,
): OccurrenceWindowController {
  const listeners = new Set<() => void>();
  let state: OccurrenceWindowState = IDLE_OCCURRENCE_WINDOW;
  let disposed = false;
  /**
   * Номер текущего обновления.
   *
   * Два жеста подряд (или смена диапазона во время запроса) дают два ответа, и
   * порядок их прихода не гарантирован. Ответ, обогнанный более новым запросом,
   * не применяется и не переписывает состояние: иначе экран показал бы фазу
   * прошлого запроса, а проекция получила бы строки диапазона, который уже не
   * выбран. Сами строки защищены guard'ом по `version`, поэтому здесь речь
   * только о состоянии и о лишней записи.
   */
  let run = 0;

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setState = (next: OccurrenceWindowState): void => {
    state = next;
    emit();
  };

  return {
    getState(): OccurrenceWindowState {
      return state;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async load(noteId: string, range: OccurrenceRange): Promise<OccurrenceWindowOutcome> {
      if (disposed) {
        return emptyOutcome('discarded', 0, null);
      }

      // Поколение фиксируется до запроса: если пользователь выйдет, пока ответ
      // едет, применять его уже некуда (AD-36).
      const epoch = ports.getEpoch();
      const previous = state;
      run += 1;
      const current = run;

      setState({ phase: 'loading', failure: null });

      let items: readonly unknown[];

      try {
        items = await ports.fetch({ noteId, range });
      } catch (error) {
        if (disposed || current !== run) {
          return emptyOutcome('discarded', 0, null);
        }

        // Отмена — не отказ окна: состояние возвращается к прежнему, экран не
        // показывает ошибку за жест, которого пользователь сам и лишил.
        if (error instanceof ApiError && error.kind === 'aborted') {
          setState(previous);
          return emptyOutcome('discarded', 0, null);
        }

        const failure = occurrenceWindowFailure(error);

        setState({ phase: 'error', failure });

        return emptyOutcome('failed', 0, failure);
      }

      // Проверка поколения — до применения и до разбора в состояние: ответ
      // мёртвой сессии не должен ни писать, ни менять то, что видит экран.
      if (disposed || current !== run || ports.getEpoch() !== epoch) {
        if (!disposed && current === run) {
          setState(previous);
        }

        return emptyOutcome('discarded', items.length, null);
      }

      try {
        const result = await ports.apply({ noteId, occurrences: items });

        if (disposed || current !== run) {
          return emptyOutcome('discarded', items.length, null);
        }

        setState({ phase: 'ready', failure: null });

        return {
          kind: 'applied',
          received: items.length,
          applied: result.applied,
          ignored: result.ignored,
          fenced: result.fenced,
          failure: null,
        };
      } catch (error) {
        if (disposed || current !== run) {
          return emptyOutcome('discarded', items.length, null);
        }

        const failure = occurrenceWindowFailure(error);

        setState({ phase: 'error', failure });

        return emptyOutcome('failed', items.length, failure);
      }
    },

    dispose(): void {
      disposed = true;
      run += 1;
      listeners.clear();
    },
  };
}

/** Минимум клиента, который нужен окну: структурно совместим с `ApiClient`. */
export interface OccurrenceWindowClient {
  listNoteOccurrences(input: {
    readonly noteId: string;
    readonly from: string;
    readonly to: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly items: readonly unknown[] }>;
}

/** Зависимости настоящего окна: база, клиент и поколение сессии. */
export interface AppOccurrenceWindowInput {
  readonly driver: SqlDriver;
  readonly client: OccurrenceWindowClient;
  readonly getEpoch: () => number;
}

/**
 * Собирает окно с настоящими портами: `GET` через `shared/api`, запись — через
 * одну эксклюзивную транзакцию движка (`withExclusiveTransaction` живёт внутри
 * `applyOccurrenceUpsertsInTransaction`, чтобы второй транзакции в очереди
 * писателя не появилось).
 *
 * Отдельная функция, потому что проводку «клиент + движок» нужно проверять без
 * рендерера и без сети: тест подставляет клиент, хук — настоящий.
 */
export function createAppOccurrenceWindow(
  input: AppOccurrenceWindowInput,
): OccurrenceWindowController {
  return createOccurrenceWindow({
    fetch: async ({ noteId, range, signal }) => {
      const page = await input.client.listNoteOccurrences({
        noteId,
        from: range.from,
        to: range.to,
        signal,
      });

      // Ответ не сохраняется: `items` уходят прямо в запись, а экран потом
      // прочитает SQLite (AD-51).
      return page.items;
    },
    apply: (payload) => applyOccurrenceUpsertsInTransaction(input.driver, payload),
    getEpoch: input.getEpoch,
  });
}
