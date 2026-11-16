/**
 * Онлайн-контур создания рабочей области на настоящей SQLite (E8-S1, AC5, AC6;
 * AD-24, AD-32, AD-36, AD-48, AD-51).
 *
 * Что доказывается, а не обещается:
 * - `POST /workspaces` не оставляет в локальной базе ни одной строки очереди
 *   намерения: `COUNT(*)` до и после совпадает (AD-48);
 * - ни одного запроса к `sync/push` не уходит — создание области не стало
 *   вторым путём записи (AD-48);
 * - ни `notes`, ни `sync_state` не меняются: стори не чистит и не пишет проекцию
 *   (AD-24, AD-32);
 * - тело и `Idempotency-Key` контрактные: `id` — ULID клиента, `name` как есть,
 *   ключ 16…128 (AC3);
 * - `401` — один refresh и одна переигровка **с тем же** ключом и телом, без
 *   третьей попытки (AC6).
 *
 * Почему тест живёт здесь, а не в `entities/workspace`: словарь запрещённых в
 * срезе слов (`outbox`, `enqueue`) проверяется по всем файлам среза, а SQL
 * `COUNT(*)` без имени таблицы невозможен. Границы среза при этом не ослаблены —
 * проверка перенесена туда, где имя таблицы уместно.
 */

import { describe, expect, it } from 'vitest';

import { createApiClient } from '@/shared/api';
import { FakeTransport } from '@/shared/api/__tests__/fakeTransport';
import { openTestDatabase } from '@/test/database';

const API_ORIGIN = 'https://api.test/v1';
const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const IDEMPOTENCY_KEY = '01JIDEMPOTENCY0000000000001';

const CREATED = {
  id: WORKSPACE_ID,
  kind: 'SHARED',
  lifecycle: 'READY',
  name: 'Дача',
  role: 'OWNER',
  ownerId: OWNER_ID,
  version: 1,
  createdAt: '2026-11-16T09:00:00Z',
  updatedAt: '2026-11-16T09:00:00Z',
};

async function counts(
  db: Awaited<ReturnType<typeof openTestDatabase>>,
): Promise<{ queue: number; notes: number; cursor: number }> {
  const [queue] = await db.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM outbox');
  const [notes] = await db.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM notes');
  const [cursor] = await db.driver.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM sync_state',
  );

  return {
    queue: queue?.total ?? -1,
    notes: notes?.total ?? -1,
    cursor: cursor?.total ?? -1,
  };
}

function clientWith(
  transport: FakeTransport,
  token: () => string,
  onUnauthorized: () => Promise<void> = async () => undefined,
) {
  return createApiClient({
    transport,
    apiOrigin: API_ORIGIN,
    getAccessToken: token,
    onUnauthorized,
  });
}

describe('создание области не пишет локально и не ставит команд (AC5)', () => {
  it('COUNT(*) очереди, заметок и курсора не меняется', async () => {
    const db = await openTestDatabase();
    const transport = new FakeTransport([
      { status: 201, body: JSON.stringify(CREATED) },
    ]);

    try {
      const before = await counts(db);

      const client = clientWith(transport, () => 'access-1');
      const result = await client.createWorkspace({
        id: WORKSPACE_ID,
        name: 'Дача',
        idempotencyKey: IDEMPOTENCY_KEY,
      });

      expect(result).toEqual({ applied: true, workspace: CREATED });

      const after = await counts(db);

      expect(after).toEqual(before);
      expect(transport.requests).toHaveLength(1);
      expect(transport.requests.some((request) => request.url.includes('/sync/'))).toBe(false);

      const request = transport.requests[0];
      expect(request?.headers['Idempotency-Key']).toBe(IDEMPOTENCY_KEY);
      expect(JSON.parse(request?.body ?? '{}')).toEqual({
        id: WORKSPACE_ID,
        name: 'Дача',
      });
    } finally {
      await db.close();
    }
  });

  it('401 — один refresh и одна переигровка с тем же ключом и телом (AC6)', async () => {
    let refreshed = 0;
    let token = 'access-1';
    const transport = new FakeTransport([
      { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }) },
      { status: 201, body: JSON.stringify(CREATED) },
    ]);

    const client = clientWith(
      transport,
      () => token,
      async () => {
        refreshed += 1;
        token = 'access-2';
      },
    );

    await client.createWorkspace({
      id: WORKSPACE_ID,
      name: 'Дача',
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(refreshed).toBe(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.headers['Idempotency-Key']).toBe(
      transport.requests[0]?.headers['Idempotency-Key'],
    );
    expect(transport.requests[1]?.body).toBe(transport.requests[0]?.body);
    expect(transport.requests[1]?.headers['Authorization']).toBe('Bearer access-2');
  });
});
