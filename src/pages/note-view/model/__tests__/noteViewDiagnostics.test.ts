/**
 * Тесты структурной строки замеров (E3-S6, AC11).
 *
 * Строка — единственный источник чисел для `measurements.md` на устройстве,
 * поэтому её формат фиксируется тестом: без чисел (или с контентом) она была бы
 * бесполезна в logcat и опасна для AD-39.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { logNoteConnection, logNoteViewOpened } from '../noteViewDiagnostics';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logNoteViewOpened', () => {
  it('печатает одну строку с блоками, ранами, размером и временем', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    logNoteViewOpened({
      mountToFirstBlockMs: 42.4,
      blocks: 7,
      spans: 19,
      documentBytes: 1234,
    });

    expect(info).toHaveBeenCalledTimes(1);

    const line = String(info.mock.calls[0]?.[0] ?? '');

    expect(line).toContain('[S3.1]');
    expect(line).toContain('blocks=7');
    expect(line).toContain('spans=19');
    expect(line).toContain('documentBytes=1234');
    // Округление до целых миллисекунд: доли в замере — шум.
    expect(line).toContain('mountToFirstBlockMs=42');
    expect(line).not.toContain('42.4');
  });
});

describe('logNoteConnection', () => {
  it('печатает состояние соединения и время от монтирования', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    logNoteConnection('reconnecting', 120.7);

    const line = String(info.mock.calls[0]?.[0] ?? '');

    expect(line).toContain('[S3.1]');
    expect(line).toContain('connection=reconnecting');
    expect(line).toContain('code=none');
    expect(line).toContain('sinceMountMs=121');
  });

  it('печатает код диагностики, но не сообщение (AD-39)', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    logNoteConnection('offline', 10, 'TICKET_FAILED');

    const line = String(info.mock.calls[0]?.[0] ?? '');

    expect(line).toContain('code=TICKET_FAILED');
    expect(line).not.toContain('ticket=');
  });
});
