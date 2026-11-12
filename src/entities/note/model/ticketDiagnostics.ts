/**
 * Диагностика отказа тикета realtime (E3-S6, AC5, AC6; AD-39).
 *
 * Зачем обёртка. Индикатор показывает только четыре состояния (AC5), и
 * «`offline`» покрывает и «сети нет», и «сервер отказал в тикете», и «ответ не
 * разобрался». На устройстве это различие иначе не видно: сообщение об ошибке
 * движок хранит, но печатать его нельзя — в нём бывает контрактный `detail`
 * (AD-39, инвариант 6 эпика: только `noteId`, `traceId`, коды и длины).
 *
 * Поэтому печатаются ровно разрешённые поля: `kind` ошибки, HTTP-статус, код
 * проблемы и длина сообщения. Ни тикета, ни URL, ни заголовков здесь нет и быть
 * не может — обёртка не читает ответ, а только перекладывает ошибку дальше.
 */

import { ApiError } from '@/shared/api';
import type { TicketProvider } from '@/shared/lib/realtime';

/** Оборачивает провайдер: отказ уходит дальше без изменений, но со строкой в logcat. */
export function withTicketDiagnostics(provider: TicketProvider): TicketProvider {
  return {
    async request(noteId) {
      try {
        return await provider.request(noteId);
      } catch (error) {
        const apiError = error instanceof ApiError ? error : null;

        console.info(
          `[S3.2] ticket-failed kind=${apiError?.kind ?? 'unknown'} ` +
            `status=${apiError?.status ?? 'none'} ` +
            `code=${apiError?.code ?? 'none'} ` +
            `retryable=${apiError === null ? 'unknown' : String(apiError.retryable)} ` +
            `messageLength=${error instanceof Error ? error.message.length : 0}`,
        );

        throw error;
      }
    },
  };
}
