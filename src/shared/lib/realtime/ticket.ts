/**
 * Получение realtime-тикета на каждую попытку (E3-S3, AC7; E3-S2, AD-6).
 *
 * Тикет одноразовый: один тикет — один upgrade. Поэтому движок не имеет права
 * ни кешировать его, ни переиспользовать при переподключении — каждая попытка
 * (включая одиночный повтор после `4001`/истёкшего тикета) запрашивает новый.
 * Этот модуль не хранит ничего между вызовами: только `request` и проверка
 * `epoch` вокруг `await`.
 *
 * Два разных интерфейса, потому что у них разные владельцы:
 *
 * - `TicketProvider` — то, что нужно движку: URL сокета и `noteGeneration`.
 *   Реализацию поставляет слой выше (`entities/note`), поэтому движок не знает
 *   ни про HTTP, ни про `shared/api` в своём ядре;
 * - `createApiTicketProvider` — готовая склейка с `shared/api` из S2 для
 *   композиционного корня: `createRealtimeTicket` уже валидирует 43 символа,
 *   возраст и хост, а `applied: false` означает «ответ пришёл после смены
 *   `epoch`» и превращается в типизированную ошибку.
 *
 * Значение тикета здесь не логируется и не попадает в сообщения ошибок: ни
 * `console`, ни `Error.message` не содержат ни тикета, ни URL (AD-39).
 */

import {
  ApiError,
  realtimeTicketAction,
  type ApiClient,
} from '../../api';
import type { RealtimeDiagnosticCode } from './status';

/** То, что движку действительно нужно от тикета. */
export interface RealtimeTicketGrant {
  /** URL сокета с ровно одним query-параметром `ticket` (S2). */
  readonly socketUrl: string;
  /** Поколение заметки; передаётся в порты вместе с байтами (AD-34). */
  readonly noteGeneration: number;
}

/**
 * Поставщик тикетов.
 *
 * `request` вызывается на каждую попытку upgrade, поэтому реализация не имеет
 * права кешировать ответ. Промис отклоняется типизированной ошибкой; значение
 * тикета в тексте ошибки не появляется.
 */
export interface TicketProvider {
  request(noteId: string): Promise<RealtimeTicketGrant>;
}

/**
 * Ответ пришёл после смены поколения сессии (AD-36).
 *
 * `createRealtimeTicket` уже умеет возвращать `{ applied: false }`; провайдер
 * превращает это в ошибку, чтобы движок не открыл сокет по тикету мёртвой
 * сессии. Движок видит этот класс и молча выбрасывает попытку.
 */
export class StaleTicketError extends Error {
  constructor() {
    super('realtime ticket belongs to a previous session epoch');
    this.name = 'StaleTicketError';
  }
}

/** Результат запроса: тикет либо «попытка отброшена вместе с поколением». */
export type RealtimeTicketRequest =
  | { readonly applied: true; readonly ticket: RealtimeTicketGrant }
  | { readonly applied: false };

export interface RequestTicketOptions {
  readonly provider: TicketProvider;
  readonly noteId: string;
  /** Поколение читается до и после `await`: тикет мёртвой сессии не нужен. */
  readonly getEpoch: () => number;
}

/**
 * Запрашивает тикет для одной попытки.
 *
 * `epoch` сравнивается после ответа, а не только до запроса: пока шёл HTTP,
 * пользователь мог выйти, и тикет принадлежит уже другой сессии. Такой ответ
 * отбрасывается до того, как будет создан сокет.
 */
export async function requestRealtimeTicket(
  options: RequestTicketOptions,
): Promise<RealtimeTicketRequest> {
  const epochBefore = options.getEpoch();

  let grant: RealtimeTicketGrant;
  try {
    grant = await options.provider.request(options.noteId);
  } catch (error) {
    if (error instanceof StaleTicketError) return { applied: false };
    throw error;
  }

  if (options.getEpoch() !== epochBefore) return { applied: false };

  assertGrant(grant);
  return { applied: true, ticket: grant };
}

/**
 * Отказ тикета в терминах движка: `retry` (сеть, `429`, `503`), `read-only`
 * (`409`/`SCHEMA_VERSION_UNSUPPORTED`), `stop` (всё остальное).
 */
export type TicketFailureAction = 'retry' | 'stop' | 'read-only';

export interface TicketFailure {
  readonly action: TicketFailureAction;
  readonly code: RealtimeDiagnosticCode;
  readonly message: string;
  readonly fatal: boolean;
}

/**
 * Классифицирует отказ тикета.
 *
 * Решение принимает `realtimeTicketAction` из S2 — единственный владелец
 * правила «какой код тикета что значит». Здесь добавляется только то, чего у
 * S2 нет: сетевой отказ и `429`/`503` ретраятся по общему backoff, а «схема не
 * поддержана»/`409` оставляют заметку читаемой.
 *
 * Сообщение берётся из `ApiError.message`: он уже прошёл redaction в S2 и не
 * содержит тикета. Любая неизвестная ошибка — стоп: повторять её значит
 * повторять один и тот же дефект.
 */
export function classifyTicketFailure(error: unknown): TicketFailure {
  if (error instanceof StaleTicketError) {
    return {
      action: 'stop',
      code: 'TICKET_FAILED',
      message: 'realtime ticket belongs to a previous session epoch',
      fatal: false,
    };
  }

  if (error instanceof ApiError) {
    const decision = realtimeTicketAction(error);
    if ('retryable' in decision) {
      return { action: 'retry', code: 'TICKET_FAILED', message: error.message, fatal: false };
    }
    if ('readOnly' in decision) {
      return { action: 'read-only', code: 'TICKET_FAILED', message: error.message, fatal: false };
    }
    return { action: 'stop', code: 'TICKET_FAILED', message: error.message, fatal: true };
  }

  const isAbort =
    error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

  return {
    action: 'stop',
    code: 'TICKET_FAILED',
    message: isAbort ? 'realtime ticket request was aborted' : 'realtime ticket request failed',
    fatal: false,
  };
}

/**
 * Готовый провайдер поверх `shared/api` (S2).
 *
 * `createRealtimeTicket` — единственная дверь к тикету: он сам валидирует 43
 * символа, возраст, хост и собирает URL с ровно одним `ticket`. Движку
 * остаётся взять `socketUrl` и `noteGeneration`.
 */
export function createApiTicketProvider(
  client: Pick<ApiClient, 'createRealtimeTicket'>,
): TicketProvider {
  return {
    async request(noteId) {
      const result = await client.createRealtimeTicket({ noteId });
      if (!result.applied) throw new StaleTicketError();

      return {
        socketUrl: result.socketUrl,
        noteGeneration: result.ticket.noteGeneration,
      };
    },
  };
}

/**
 * Проверяет форму ответа провайдера.
 *
 * Провайдер инъектируется, поэтому «сокет-URL пришёл числом» — не повод
 * отправить `undefined` в конструктор сокета: это типизированный отказ, который
 * движок превратит в стоп.
 */
function assertGrant(grant: RealtimeTicketGrant): void {
  if (typeof grant.socketUrl !== 'string' || grant.socketUrl.length === 0) {
    throw new Error('realtime ticket provider returned an empty socket URL');
  }
  if (
    !Number.isInteger(grant.noteGeneration) ||
    grant.noteGeneration < 1
  ) {
    throw new Error('realtime ticket provider returned an invalid note generation');
  }
}
