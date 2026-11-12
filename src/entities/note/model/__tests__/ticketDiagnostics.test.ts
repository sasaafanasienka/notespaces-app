/**
 * Тесты диагностики тикета (E3-S6, AC5, AD-39).
 *
 * Строка нужна ровно для одного: на устройстве отличить «нет сети» от «сервер
 * отказал в тикете» и «ответ не разобрался». Поэтому проверяется, что в неё
 * попадают только разрешённые поля — код, статус, длина сообщения — и что ошибка
 * уходит дальше без изменений.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/shared/api';

import { withTicketDiagnostics } from '../ticketDiagnostics';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('withTicketDiagnostics', () => {
  it('пропускает успешный тикет без строки в лог', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const provider = withTicketDiagnostics({
      request: async () => ({
        socketUrl: 'wss://realtime.test/v1/realtime?ticket=abc',
        noteGeneration: 3,
      }),
    });

    const grant = await provider.request('n1');

    expect(grant.noteGeneration).toBe(3);
    expect(info).not.toHaveBeenCalled();
  });

  it('печатает код, статус, флаг повтора и длину — без сообщения и тикета', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const failure = ApiError.network();
    const provider = withTicketDiagnostics({
      request: async () => {
        throw failure;
      },
    });

    await expect(provider.request('n1')).rejects.toBe(failure);

    const line = String(info.mock.calls[0]?.[0] ?? '');

    expect(line).toContain('[S3.2] ticket-failed');
    expect(line).toContain('kind=network');
    expect(line).toContain('status=none');
    expect(line).toContain('retryable=true');
    expect(line).toContain(`messageLength=${'Network request failed'.length}`);
    // Сообщение целиком не печатается: в нём бывает контрактный detail (AD-39).
    expect(line).not.toContain('Network request failed');
  });

  it('неизвестная ошибка печатается как unknown, но уходит дальше', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const failure = new Error('boom');
    const provider = withTicketDiagnostics({
      request: async () => {
        throw failure;
      },
    });

    await expect(provider.request('n1')).rejects.toBe(failure);

    const line = String(info.mock.calls[0]?.[0] ?? '');
    expect(line).toContain('kind=unknown');
    expect(line).toContain('retryable=unknown');
  });
});
