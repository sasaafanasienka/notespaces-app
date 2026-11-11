/**
 * База для тестов: `nodeDriver` + `openDatabase` + `close` (AC10).
 *
 * Тесты не должны повторять открытие/закрытие и уборку временного каталога —
 * иначе каждая стори делает это по-своему и где-нибудь forget `rm` на Windows
 * оставляет файл, который мешает следующему прогону. Возвращается обычный `Db`
 * из публичного API среза: тест видит ровно тот контракт, что и приложение,
 * но соединение открыто на временном файле и уже доведено до
 * `LATEST_SCHEMA_VERSION`.
 *
 * `:memory:` не используется: у него нет WAL, и режим журнала, на котором
 * держится AD-25, в тестах не проверялся бы вовсе.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Db } from '../shared/lib/storage';
import { openNodeDatabase } from '../shared/lib/storage/db/nodeDriver';
import { openDatabase } from '../shared/lib/storage/db/openDatabase';

/**
 * Открывает пустую мигрированную базу во временном каталоге.
 * `close()` закрывает соединение и удаляет каталог — его нужно вызвать всегда.
 */
export async function openTestDatabase(): Promise<Db> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-test-'));
  const path = join(directory, 'notespaces.db');

  const handle = await openNodeDatabase(path);
  const db = await openDatabase(handle);

  return {
    driver: db.driver,
    schemaVersion: db.schemaVersion,
    async close(): Promise<void> {
      try {
        await db.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
