import { describe, expect, it } from 'vitest';

import { FakeTransport } from '../../shared/api/__tests__/fakeTransport';
import { openTestDatabase } from '../database';

/**
 * Тестовая инфраструктура (AC10).
 *
 * Проверяется именно то, чем будут пользоваться следующие стори: `fetch`
 * запрещён глобально setup-файлом, `FakeTransport` отдаёт сценарий по очереди и
 * умеет отмену, `openTestDatabase()` даёт мигрированную базу на временном файле
 * и закрывается.
 */

describe('test infrastructure', () => {
  it('forbids network access in every test (AC10)', () => {
    expect(() => fetch('https://example.invalid/v1/me')).toThrow(
      /Network access is disabled in tests/,
    );
  });

  it('replies in order and records every request (AC10)', async () => {
    const transport = new FakeTransport([
      { status: 200, headers: { ETag: '"ncb1.a"' }, body: 'one' },
      { status: 304, headers: { ETag: '"ncb1.a"' } },
    ]);

    const first = await transport.request({
      method: 'GET',
      url: 'https://api.test/v1/notes/01JN/content',
      headers: { 'If-None-Match': '"ncb1.a"' },
    });
    const second = await transport.request({
      method: 'GET',
      url: 'https://api.test/v1/notes/01JN/content',
    });

    expect(first).toMatchObject({ status: 200, text: 'one' });
    expect(second).toMatchObject({ status: 304, text: '' });
    expect(transport.remaining).toBe(0);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[0]?.headers['If-None-Match']).toBe('"ncb1.a"');
    expect(transport.requests[0]?.method).toBe('GET');
  });

  it('supports AbortSignal for hanging responses (AC10)', async () => {
    const controller = new AbortController();
    const transport = new FakeTransport([{ hang: true }]);

    const promise = transport.request({
      method: 'GET',
      url: 'https://api.test/v1/me',
      signal: controller.signal,
    });
    controller.abort();

    await expect(promise).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('rejects a request whose signal is already aborted (AC10)', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      new FakeTransport([{ status: 200 }]).request({
        method: 'GET',
        url: 'https://api.test/v1/me',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('fails loudly when the script runs out (AC10)', async () => {
    await expect(
      new FakeTransport().request({ method: 'GET', url: 'https://api.test/v1/me' }),
    ).rejects.toThrow(/no scripted response left/);
  });

  it('opens a migrated database on a temporary file and closes it (AC10)', async () => {
    const db = await openTestDatabase();

    expect(db.schemaVersion).toBe(10);

    const tables = await db.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(tables.map(({ name }) => name)).toEqual([
      'access_revocations',
      'note_drafts',
      'note_saved_revisions',
      'notes',
      'occurrences',
      'outbox',
      'schedules',
      'sync_state',
      'workspaces',
      'yjs_snapshot',
      'yjs_updates',
    ]);

    await db.close();

    await expect(db.driver.getAll('SELECT 1')).rejects.toThrow();
  });
});
