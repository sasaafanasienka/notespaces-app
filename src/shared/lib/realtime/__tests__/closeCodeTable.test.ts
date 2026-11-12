import { describe, expect, it } from 'vitest';

import { REALTIME_BACKOFF_MAX_MS, REALTIME_BACKOFF_INITIAL_MS } from '@/shared/config';

import {
  CLOSE_CODE_CASES,
  closeCodeSummaryLine,
  expectedObservation,
  observeCloseCode,
  type CloseCodeObservation,
} from '../../../../test/convergence/closeCodeObservations';

/**
 * Сводная таблица кодов закрытия с наблюдаемым результатом (E3-S7, AC4;
 * AD-33).
 *
 * S3 доказал маршрутизацию на чистой функции `routeClose`; здесь исполняется
 * таблица целиком на настоящем движке, фейковом сокете и фейковом сервере. Для
 * каждого кода фиксируется **наблюдаемое**, а не внутреннее решение:
 *
 * - сколько раз создан `new WebSocket` (это и есть «сколько соединений открыл
 *   клиент»);
 * - сколько POST'ов тикета ушло (один тикет — один upgrade, AD-33);
 * - с какой задержкой запланирован повтор (`250…30 000` мс — контракт);
 * - какой финальный статус увидел бы экран;
 * - какой типизированный код остался в `lastError`;
 * - что порт получил уведомление (`ACCESS_REVOKED` → барьер, `NOTE_DELETED` →
 *   стоп).
 *
 * Отдельно проверяется, что тикеты в повторах **разные**: переиспользованный
 * тикет сломал бы семантику `4001` (он существует именно потому, что тикет
 * одноразовый). Таблица печатается строкой `[S3.2]` и перенесена в
 * `measurements.md` § S3.2.
 */

function expectObservation(
  observations: readonly CloseCodeObservation[],
  index: number,
): CloseCodeObservation {
  const spec = CLOSE_CODE_CASES[index];
  const observation = observations[index];

  expect(spec).toBeDefined();
  expect(observation).toBeDefined();

  const expected = expectedObservation(spec as (typeof CLOSE_CODE_CASES)[number]);
  const actual = observation as CloseCodeObservation;

  expect(actual, `${actual.label}: sockets/tickets/status/code`).toMatchObject(expected);

  if (spec?.expected.accessRevoked !== undefined) {
    expect(actual.accessRevoked).toBe(spec.expected.accessRevoked);
  }
  if (spec?.expected.noteDeleted !== undefined) {
    expect(actual.noteDeleted).toBe(spec.expected.noteDeleted);
  }

  if (spec?.retry === true) {
    // Backoff — часть контракта, а не деталь: 250 мс ≤ задержка ≤ 30 000 мс.
    expect(actual.retryDelayMs).not.toBeNull();
    expect(actual.retryDelayMs as number).toBeGreaterThanOrEqual(REALTIME_BACKOFF_INITIAL_MS);
    expect(actual.retryDelayMs as number).toBeLessThanOrEqual(REALTIME_BACKOFF_MAX_MS);
    // Повтор всегда означает новый тикет: иначе `4001`/`1008` лечились бы
    // переиспользованием, а оно запрещено контрактом.
    expect(actual.retryTicketsDistinct, `${actual.label}: tickets`).toBe(true);
  } else {
    expect(actual.retryDelayMs).toBeNull();
    expect(actual.retryTicketsDistinct).toBeNull();
  }

  return actual;
}

describe('close code table observations (E3-S7 AC4)', () => {
  it('executes every contract close code and observes sockets, tickets and status', async () => {
    const observations: CloseCodeObservation[] = [];

    for (const spec of CLOSE_CODE_CASES) {
      observations.push(await observeCloseCode(spec));
    }

    for (let index = 0; index < CLOSE_CODE_CASES.length; index += 1) {
      expectObservation(observations, index);
    }

    // Сводка для отчёта и `measurements.md` § S3.2: код → наблюдение.
    console.log(closeCodeSummaryLine(observations));
  });

  it('never reuses a ticket between retries and never exceeds one retry for 4001', async () => {
    const consumed = CLOSE_CODE_CASES.find((spec) => spec.code === 4001);

    expect(consumed).toBeDefined();

    const observation = await observeCloseCode(consumed as (typeof CLOSE_CODE_CASES)[number]);

    // Второй `4001` не открывает третье соединение и не просит третий тикет:
    // одноразовый повтор уже был.
    expect(observation.sockets).toBe(2);
    expect(observation.ticketPosts).toBe(2);
    expect(observation.retryTicketsDistinct).toBe(true);
    expect(observation.status).toBe('offline');
  });
});
