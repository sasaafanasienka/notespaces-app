/**
 * Тикет отозванной заметки не запрашивается (E6-S5, AC3; AD-32, AD-39).
 *
 * Зачем обёртка именно здесь. Проверка «доступ отозван» живёт в
 * `shared/lib/content` (`access/fence.ts`), а тикет — понятие realtime и его
 * композиционного корня. Контентный слой не имеет права знать про тикеты: этого
 * требует существующий страж `shared/api` (тикет упоминается только там, где он
 * выдаётся и чистится). Поэтому обёртка лежит рядом с диагностикой тикета — в
 * `entities/note`, там же, где провайдер собирается.
 *
 * Зачем проверка до сети. Отказ обязан случиться **до** запроса: заметка
 * отозванного workspace получает типизированный `ACCESS_REVOKED` из набора
 * fence'а, а `POST /realtime/tickets` не уходит вовсе. Порядок обёрток на
 * композиционном корне — «fence снаружи диагностики»: отказавший тикет не
 * должен попасть в диагностику как сетевой отказ, иначе причина будет названа
 * неверно.
 */

import { assertNoteWritable } from '@/shared/lib/content';
import type { TicketProvider } from '@/shared/lib/realtime';

/**
 * Оборачивает провайдер тикетов проверкой fence.
 *
 * Возвращается структурно тот же `TicketProvider`: движку не нужно знать, что
 * перед ним стоит ещё один слой, а вызывающему — что отказ пришёл из набора, а
 * не из HTTP. Тип ошибки — `AccessRevokedError` с кодом `ACCESS_REVOKED`.
 */
export function withFenceGuard(provider: TicketProvider): TicketProvider {
  return {
    async request(noteId) {
      assertNoteWritable(noteId);
      return provider.request(noteId);
    },
  };
}
