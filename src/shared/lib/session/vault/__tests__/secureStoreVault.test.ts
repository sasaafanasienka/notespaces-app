import { describe, expect, it } from 'vitest';

import { TOKEN_KEYS } from '../types';
import {
  createSecureStoreVault,
  type SecureStoreAdapter,
} from '../secureStoreVault';

/**
 * Хранилище токенов на фейковом адаптере (AC4).
 *
 * Настоящее хранилище ОС — нативный модуль: в Node его нет, а проверять надо
 * ровно маппинг «наш ключ → запись в SecureStore» и отсутствие побочных
 * эффектов (повторное удаление, удаление «всего хранилища»). Поэтому адаптер
 * подставлен, а сам нативный модуль даже не загружается: `secureStoreVault.ts`
 * делает `import()` лениво, и тест доказывает, что без вызова методов импорта нет.
 */

interface FakeAdapter extends SecureStoreAdapter {
  readonly entries: Map<string, string>;
  readonly calls: string[];
}

function createFakeAdapter(): FakeAdapter {
  const entries = new Map<string, string>();
  const calls: string[] = [];

  return {
    entries,
    calls,
    async getItem(key: string): Promise<string | null> {
      calls.push(`get:${key}`);
      return entries.get(key) ?? null;
    },
    async setItem(key: string, value: string): Promise<void> {
      calls.push(`set:${key}`);
      entries.set(key, value);
    },
    async removeItem(key: string): Promise<void> {
      calls.push(`remove:${key}`);
      entries.delete(key);
    },
  };
}

describe('secure store vault', () => {
  it('uses exactly the declared token keys', () => {
    expect(Object.values(TOKEN_KEYS)).toEqual([
      'session.access',
      'session.refresh',
      'session.accessExpiresAt',
    ]);
  });

  it('round-trips a value under the same key', async () => {
    const adapter = createFakeAdapter();
    const vault = createSecureStoreVault(adapter);

    await vault.set(TOKEN_KEYS.refresh, 'refresh-1');
    await vault.set(TOKEN_KEYS.access, 'access-1');
    await vault.set(TOKEN_KEYS.accessExpiresAt, '2026-11-11T00:00:00Z');

    expect(await vault.get(TOKEN_KEYS.refresh)).toBe('refresh-1');
    expect(await vault.get(TOKEN_KEYS.access)).toBe('access-1');
    expect(await vault.get(TOKEN_KEYS.accessExpiresAt)).toBe('2026-11-11T00:00:00Z');

    // Ключи не преобразуются: движок и хранилище говорят одними именами.
    expect([...adapter.entries.keys()].sort()).toEqual([
      'session.access',
      'session.accessExpiresAt',
      'session.refresh',
    ]);
  });

  it('returns null for a missing key', async () => {
    const vault = createSecureStoreVault(createFakeAdapter());

    expect(await vault.get(TOKEN_KEYS.refresh)).toBeNull();
  });

  it('deletes only the requested key', async () => {
    const adapter = createFakeAdapter();
    const vault = createSecureStoreVault(adapter);

    await vault.set(TOKEN_KEYS.access, 'access-1');
    await vault.set(TOKEN_KEYS.refresh, 'refresh-1');

    await vault.delete(TOKEN_KEYS.access);

    expect(adapter.entries.has('session.access')).toBe(false);
    expect(adapter.entries.get('session.refresh')).toBe('refresh-1');
  });

  it('treats deleting a missing key as a no-op', async () => {
    const adapter = createFakeAdapter();
    const vault = createSecureStoreVault(adapter);

    await expect(vault.delete(TOKEN_KEYS.access)).resolves.toBeUndefined();
    expect(adapter.calls).toEqual(['remove:session.access']);
  });

  it('overwrites a value instead of appending', async () => {
    const adapter = createFakeAdapter();
    const vault = createSecureStoreVault(adapter);

    await vault.set(TOKEN_KEYS.access, 'first');
    await vault.set(TOKEN_KEYS.access, 'second');

    expect(await vault.get(TOKEN_KEYS.access)).toBe('second');
  });
});
