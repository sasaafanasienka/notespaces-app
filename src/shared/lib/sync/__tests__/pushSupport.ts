/**
 * Общая оснастка тестов push (E6-S3).
 *
 * Здесь только то, что должно быть одинаковым во всех файлах: настоящая SQLite
 * (`openTestDatabase`), сценарный транспорт без сети, детерминированные
 * `commandId` и сборка ответов руками. Ни одного утверждения — тесты остаются в
 * своих файлах.
 *
 * Почему клиент настоящий. Тело запроса — часть AC1, и проверять его на
 * поддельном клиенте значило бы доказывать, что движок передал строки, но не что
 * `POST /sync/push` несёт ровно `{"commands":[<сохранённые строки>]}`. Поэтому
 * движок получает `createApiClient` поверх `FakeTransport`, а тест читает
 * записанный запрос.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApiClient, type ApiClient, type MetadataConflict } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import type { Db } from '@/shared/lib/storage';
import { openNodeDatabase } from '@/shared/lib/storage/db/nodeDriver';
import { openDatabase } from '@/shared/lib/storage/db/openDatabase';
import { openTestDatabase } from '@/test/database';

import { enqueueCommand, type EnqueueCommandInput, type OutboxCommand } from '../outbox';
import { commandIds } from '../outbox/__tests__/support';
import { runPush, type PushPorts, type PushRunResult } from '../push';

/** База API теста: сравнение URL целиком, без реального хоста. */
export const TEST_API_ORIGIN = 'https://api.test/v2';

/** Access-токен теста: проверяется, что он едет только заголовком. */
export const TEST_ACCESS_TOKEN = 'access-push-1';

/** Сборка движка и её зависимости, которые нужны каждому тесту. */
export interface PushFixture {
  readonly db: Db;
  readonly transport: FakeTransport;
  /** Задержки, записанные паузой движка (не реальные таймеры). */
  readonly sleeps: number[];
  readonly client: ApiClient;
  readonly ports: PushPorts;
  /** Ставит команду в очередь детерминированным `commandId`. */
  enqueue(input: EnqueueCommandInput): Promise<OutboxCommand>;
  /** Один проход; `overrides` меняет порты (epoch, пауза, попытки). */
  run(overrides?: Partial<PushPorts>): Promise<PushRunResult>;
}

export interface OpenPushFixtureOptions {
  readonly steps?: readonly FakeStep[];
  readonly db?: Db;
  readonly onUnauthorized?: () => Promise<void> | void;
  readonly getAccessToken?: () => string | null;
  readonly getEpoch?: () => number;
  /**
   * Активный edit context для schedule-команд (E11-S5). По умолчанию тестовый
   * контекст с фиксированными `editSessionId`/`fence`, чтобы прежние сценарии
   * push расписания продолжали доказывать свою часть контракта.
   */
  readonly getEditContext?: PushPorts['getEditContext'];
}

/** Собирает базу, транспорт, клиент и порты движка. */
export async function openPushFixture(
  options: OpenPushFixtureOptions = {},
): Promise<PushFixture> {
  const db = options.db ?? (await openTestDatabase());
  const transport = new FakeTransport(options.steps ?? []);
  const sleeps: number[] = [];
  const nextCommandId = commandIds();

  const client = createApiClient({
    transport,
    apiOrigin: TEST_API_ORIGIN,
    apiV2Origin: TEST_API_ORIGIN,
    getAccessToken: options.getAccessToken ?? (() => TEST_ACCESS_TOKEN),
    onUnauthorized: options.onUnauthorized,
    getEpoch: options.getEpoch,
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  const ports: PushPorts = {
    driver: db.driver,
    client,
    getEpoch: options.getEpoch,
    getEditContext:
      options.getEditContext ??
      ((noteId) => ({
        noteId,
        editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
        fence: 1,
      })),
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };

  return {
    db,
    transport,
    sleeps,
    client,
    ports,
    enqueue: (input) => enqueueCommand(db.driver, input, { createCommandId: nextCommandId }),
    run: (overrides = {}) => runPush({ ...ports, ...overrides }),
  };
}

/** `APPLIED`-результат контракта с `entityId` и `version`. */
export function appliedResult(
  commandId: string,
  entityId: string,
  version = 2,
  duplicate = false,
): Record<string, unknown> {
  return { commandId, status: 'APPLIED', duplicate, entityId, version };
}

/** `MetadataConflict` в том виде, в каком его присылает сервер. */
export function metadataConflict(
  entityId: string,
  currentVersion = 5,
): MetadataConflict {
  return {
    entityId,
    currentVersion,
    fields: [
      { path: 'title', base: 'a', local: 'b', remote: 'c' },
      { path: 'lifecycle', base: null, local: 'READY', remote: 'TOMBSTONED' },
    ],
  };
}

/** `CONFLICT`-результат контракта. */
export function conflictResult(
  commandId: string,
  conflict: MetadataConflict,
  duplicate = false,
): Record<string, unknown> {
  return { commandId, status: 'CONFLICT', duplicate, conflict };
}

/** `REJECTED`-результат контракта с типизированным `problem`. */
export function rejectedResult(
  commandId: string,
  code: string,
  duplicate = false,
  status = 422,
): Record<string, unknown> {
  return {
    commandId,
    status: 'REJECTED',
    duplicate,
    problem: {
      type: 'about:blank',
      title: 'Rejected',
      status,
      code,
      traceId: 'trace-rejected',
    },
  };
}

/** `200` ответ push с результатами в порядке запроса. */
export function pushResponse(results: readonly unknown[]): FakeStep {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ results }),
  };
}

/** Документ `application/problem+json` заданного статуса и кода. */
export function problemStep(
  status: number,
  code: string,
  headers: Readonly<Record<string, string>> = {},
): FakeStep {
  return {
    status,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
    body: JSON.stringify({ type: 'about:blank', title: 'Failure', status, code, traceId: 'trace-1' }),
  };
}

/** Число строк таблицы: доказательство, что push не трогает проекцию и контент. */
export async function tableCount(
  db: Db,
  table: 'notes' | 'yjs_snapshot' | 'yjs_updates' | 'outbox',
): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`);

  return rows[0]?.total ?? 0;
}

/** База, которую можно закрыть и открыть заново на том же файле. */
export interface PersistentDatabase {
  readonly db: Db;
  /** Переоткрывает файл: доказательство, что строка пережила «рестарт». */
  reopen(): Promise<Db>;
  /** Закрывает соединение и удаляет каталог. */
  close(): Promise<void>;
}

/**
 * Открывает базу, которую можно переоткрыть.
 *
 * `openTestDatabase` закрывает и удаляет каталог, поэтому «после рестарта» на нём
 * не проверить. Здесь путь живёт между открытиями: строка читается из того же
 * файла новым соединением, а не из памяти предыдущего.
 */
export async function openPersistentDatabase(): Promise<PersistentDatabase> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-push-'));
  const path = join(directory, 'notespaces.db');

  async function open(): Promise<Db> {
    const handle = await openNodeDatabase(path);

    return openDatabase(handle);
  }

  let current = await open();

  return {
    get db(): Db {
      return current;
    },
    async reopen(): Promise<Db> {
      await current.close();
      current = await open();

      return current;
    },
    async close(): Promise<void> {
      try {
        await current.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
